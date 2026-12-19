// Integration test with a mock DSH UI answerer. Uses its own temporary DSH_HOME
// and never writes the real user's consent file. Requires Windows, installed
// Firefox and Microsoft Edge, and network access for live pages.
//
// The tests verify automatic capture policy: a whole native screenshot only
// when it fits within 2048x2048px; otherwise a bounded snapshot tile plus
// browser_view({continuation:true}) for unseen tiles. Explicit full_page:true
// is an upfront or saved-page opt-in. Images come from the browsers' own
// screenshot features: Firefox built-in Screenshot and Edge Web capture.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

const testHome = mkdtempSync(join(tmpdir(), 'browser-search-consent-test-'))
process.env.DSH_HOME = testHome
const { apply } = await import(pathToFileURL(resolve('plugins/browser-search/index.js')).href)

const tools = new Map()
const savedImages = []
let disposer
let askCalls = 0
let answerLabel = 'Разрешить'
let prompt
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  attachments: {
    async saveImage({ data, mediaType, name }) {
      const bytes = Buffer.from(data)
      savedImages.push({ bytes, mediaType, name })
      return { attachmentId: `att_test_${savedImages.length}`, mediaType, bytes: bytes.byteLength, width: mediaType === 'image/jpeg' ? 1277 : 1445, height: mediaType === 'image/jpeg' ? 7153 : 7836, name }
    },
  },
  userQuestions: {
    async ask(request) {
      askCalls++
      prompt = request
      assert.ok(request.agent, 'live root agent must be forwarded')
      assert.ok(request.signal, 'cancellation signal must be forwarded')
      return { answers: [{ id: request.questions[0].id, selected: [answerLabel] }] }
    },
  },
  systemPrompt: {
    section(definition) { ctx.guide = definition; return () => {} },
  },
  effect(fn) { disposer = fn() },
}
apply(ctx)

// A local fixture checks the width side of the policy and horizontal tiling.
// Firefox lays the 3000 CSS px box out at 130% and saves a native PNG wider than
// 2048px. The default must be only the leftmost bounded tile; continuation reads
// the unseen right side from the same saved original.
const fixture = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end('<!doctype html><meta charset="utf-8"><title>Wide policy fixture</title><style>html,body{margin:0;width:3000px;height:900px;overflow:hidden}body{background:linear-gradient(90deg,#fde68a 0 2048px,#0e7490 2048px)}</style><h1 style="margin:40px">Wide fixture: right cyan part starts at x=2048</h1>')
})
await new Promise((resolveListen) => fixture.listen(0, '127.0.0.1', resolveListen))
fixture.unref()
const wideFixtureUrl = `http://127.0.0.1:${fixture.address().port}/wide-policy-fixture`

const allTools = ['browser_fetch', 'browser_find', 'browser_search', 'browser_search_doctor', 'browser_view']
assert.deepEqual([...tools.keys()].sort(), allTools)
const toolSchemas = JSON.stringify([...tools.values()].map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })))
const untestedBrowser = String.fromCharCode(99, 104, 114, 111, 109, 101)
assert.equal(toolSchemas.toLowerCase().includes(untestedBrowser), false, 'unsupported untested browser must not be exposed in tool definitions')
assert.deepEqual(tools.get('browser_search').parameters.properties.browser.enum, ['auto', 'firefox', 'edge'])
assert.deepEqual(tools.get('browser_fetch').parameters.properties.browser.enum, ['auto', 'firefox', 'edge'])
assert.equal(tools.get('browser_search').parameters.properties.full_page.default, undefined, 'full-page must not be the default')
assert.equal(tools.get('browser_fetch').parameters.properties.full_page.default, undefined, 'full-page must not be the default')
assert.match(tools.get('browser_view').parameters.properties.continuation.description, /next unseen bounded tile/)
assert.match(tools.get('browser_view').parameters.properties.full_page.description, /Explicit whole-page opt-in/)
assert.match(ctx.guide.text, /Default capture is automatic/)
assert.match(ctx.guide.text, /Automatic 2048px policy/)
assert.match(ctx.guide.text, /NOT the full page/)
assert.match(ctx.guide.text, /browser_view\(\{continuation: true\}\)/)
assert.match(ctx.guide.text, /Whole page is opt-in, never the default/)
assert.match(ctx.guide.text, /not recommended for unfamiliar sites where the amount of content is unknown/)
assert.match(ctx.guide.text, /Firefox Screenshot → Save full page \(PNG\)/)
assert.match(ctx.guide.text, /Microsoft Edge Web capture → Capture full page \(JPEG\)/)
assert.match(ctx.guide.text, /never stitches viewport captures/)
assert.equal(ctx.guide.text.toLowerCase().includes(untestedBrowser), false, 'unsupported untested browser must not be mentioned to the model')
assert.equal(ctx.guide.interpolate, false)
console.log('REGISTERED', [...tools.keys()].join(', '), 'prompt_chars=', ctx.guide.text.length)

const abort = new AbortController()
const exec = { agent: { id: 'mock-root' }, signal: abort.signal }
const started = Date.now()
const doctors = []
const doctor = async () => {
  const result = await tools.get('browser_search_doctor').execute({}, exec)
  doctors.push(result)
  return result
}
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const latestSaved = () => savedImages.at(-1)
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex').slice(0, 12)
const latency = []
const run = async (name, args) => {
  const startedAt = performance.now()
  const result = await tools.get(name).execute(args, exec)
  const wallMs = Math.round(performance.now() - startedAt)
  latency.push({ name, wallMs, hostMs: result.durationMs })
  assert.ok(wallMs <= 5000, `${name} with ${JSON.stringify(args).slice(0, 160)} took ${wallMs}ms wall time; alpha.6 ceiling is 5000ms`)
  assert.ok(result.durationMs <= wallMs, 'native duration must fit inside end-to-end tool wall time')
  if (wallMs > 4000) console.log('SLOW_BUT_UNDER_CEILING', name, wallMs, 'ms host=', result.durationMs, JSON.stringify(args).slice(0, 120))
  return result
}
const renderText = (name, value) => tools.get(name).output.render({}, value)[1].text

const before = await doctor()
assert.equal(before.version, '0.3.0-alpha.6')
assert.deepEqual(Object.keys(before.browsers).sort(), ['edge', 'firefox'])
assert.deepEqual(Object.keys(before.fullPage).sort(), ['edge', 'firefox'])
assert.equal(before.fullPage.firefox.includes('Save full page'), true)
assert.equal(before.fullPage.edge.includes('Capture full page'), true)
assert.equal(before.defaultCapture, 'auto')
assert.equal(before.snapshotLimitPx, 2048)
assert.match(before.defaultPolicy, /both sides fit within 2048px/)
assert.match(before.defaultPolicy, /browser_view\(\{continuation:true\}\)/)
assert.equal(before.stitchedByHost, false)
assert.equal(before.clipboardUsed, false)
assert.equal(before.consent.required, true)
assert.equal(before.consent.granted, false)
assert.equal(before.running, null)
assert.equal(askCalls, 0, 'doctor must not request consent or launch a browser')
console.log('DOCTOR', before.version, 'installed=', Object.entries(before.browsers).filter(([, value]) => value.installed).map(([key]) => key).join('+'), 'consent_granted=', before.consent.granted, 'policy=', before.defaultCapture, before.snapshotLimitPx)

// Firefox: tall live Google results. The browser saves its native full PNG, but
// the default response must be only the first bounded snapshot tile.
const searchStart = Date.now()
const search = await run('browser_search', { query: "aaii index it's", browser: 'firefox' })
assert.equal(askCalls, 1, 'consent must be asked exactly once before launch')
assert.equal(prompt.questions[0].id, 'browser-search-consent-v1')
assert.ok(prompt.questions[0].options.some((o) => o.label === 'Разрешить'))
assert.match(prompt.questions[0].detail, /Firefox или Microsoft Edge/)
assert.equal(prompt.questions[0].detail.toLowerCase().includes(untestedBrowser), false)
const consentFile = join(testHome, 'browser-search', 'consent.json')
assert.ok(existsSync(consentFile), 'positive answer must be persisted')
assert.equal(JSON.parse(readFileSync(consentFile, 'utf8')).granted, true)
assert.equal(search.ok, true)
assert.equal(search.kind, 'search')
assert.equal(search.pageScaleFactor, 1.3)
assert.equal(search.image.fullPage, false, 'a page taller than 2048px must not be returned whole by default')
assert.equal(search.image.snapshot, true)
assert.equal(search.image.autoSnapshot, true)
assert.equal(search.image.continuation, false)
assert.equal(search.image.selection, 'auto-snapshot')
assert.equal(search.image.snapshotMaxPx, 2048)
assert.equal(search.image.croppedFromFullPage, true)
assert.equal(search.image.derivedFromNativeFullPage, true)
assert.equal(search.image.browserNative, false)
assert.equal(search.image.captureEngine, 'firefox-built-in-screenshot')
assert.equal(search.image.sourceFormat, 'PNG')
assert.equal(search.image.format, 'PNG')
assert.equal(search.image.mediaType, 'image/png')
assert.ok(search.image.width >= 1400 && search.image.width <= 1500, 'Firefox native width should come from its dedicated profile renderer')
assert.equal(search.image.height, 2048, 'default snapshot height is capped at 2048px')
assert.equal(search.image.pageWidth, search.image.width)
assert.equal(search.image.sourceHeight, search.image.pageHeight)
assert.ok(search.image.pageHeight > 2048, 'Google results must extend beyond the automatic limit')
assert.deepEqual(search.image.regionPixels, { x: 0, y: 0, width: search.image.width, height: 2048 })
assert.equal(search.image.nextSlice.x, 0)
assert.equal(search.image.nextSlice.y, 2048)
assert.equal(search.image.nextSlice.width, search.image.width)
assert.equal(search.image.remainingTiles, Math.ceil(search.image.pageHeight / 2048) - 1)
assert.ok(search.results.length >= 5, 'search should expose results from the accessibility tree')
assert.equal(search.attachment.attachmentId, 'att_test_1')
assert.equal(latestSaved().mediaType, 'image/png')
assert.equal(latestSaved().name, 'browser-search-snapshot.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature), 'derived Firefox snapshot must be a real PNG')
assert.equal(latestSaved().bytes.byteLength, search.image.bytes)
const searchBlocks = tools.get('browser_search').output.render({}, search)
assert.equal(searchBlocks[0].type, 'image')
assert.equal(searchBlocks[0].attachment.attachmentId, 'att_test_1')
assert.equal(searchBlocks[1].type, 'text')
assert.match(searchBlocks[1].text, /^Browser snapshot \(not the full page\): /)
assert.match(searchBlocks[1].text, /Bounded snapshot, NOT the full page: PNG \d+x2048px/)
assert.match(searchBlocks[1].text, /exceeds the 2048px limit in height/)
assert.match(searchBlocks[1].text, /The browser rendered the saved original; the plugin cropped this tile and did not stitch it/)
assert.match(searchBlocks[1].text, /Saved source format: PNG/)
assert.match(searchBlocks[1].text, /browser_view\(\{continuation: true\}\) returns pixels x=0\.\.\d+, y=2048\.\.\d+/)
assert.match(searchBlocks[1].text, /Whole-page opt-in, not recommended for unfamiliar sites/)
assert.match(searchBlocks[1].text, /browser_view\(\{full_page: true\}\) returns the whole saved original now/)
assert.match(searchBlocks[1].text, /after viewing several pages on the same site/)
assert.doesNotMatch(searchBlocks[1].text, /^Full-page screenshot/m)
console.log('SEARCH firefox tall => SNAPSHOT', search.session.title, `shown=${search.image.width}x${search.image.height}`, `page=${search.image.pageWidth}x${search.image.pageHeight}`, `next_y=${search.image.nextSlice.y}`, 'results=', search.results.length, 'sha=', sha(latestSaved().bytes), 'ms=', Date.now() - searchStart)

const after = await doctor()
assert.equal(after.consent.granted, true)
assert.equal(after.running.browser, 'firefox')
assert.equal(after.defaultCapture, 'auto')

// Continuation returns only the remaining unseen bottom tile(s), never the top.
const tiles = [{ x: 0, y: 0, width: search.image.width, height: 2048 }]
let expectedY = 2048
let lastContinuation
for (let guard = 0; expectedY < search.image.pageHeight && guard < 12; guard++) {
  const remainingH = Math.min(2048, search.image.pageHeight - expectedY)
  const tile = await run('browser_view', { continuation: true })
  lastContinuation = tile
  assert.equal(tile.kind, 'view')
  assert.equal(tile.session.browser, 'firefox')
  assert.equal(tile.image.fullPage, false)
  assert.equal(tile.image.snapshot, true)
  assert.equal(tile.image.autoSnapshot, false)
  assert.equal(tile.image.continuation, true)
  assert.equal(tile.image.selection, 'continuation')
  assert.equal(tile.image.width, search.image.pageWidth)
  assert.equal(tile.image.height, remainingH)
  assert.deepEqual(tile.image.regionPixels, { x: 0, y: expectedY, width: search.image.pageWidth, height: remainingH })
  assert.equal(tile.image.pageHeight, search.image.pageHeight)
  assert.equal(tile.image.sourceFormat, 'PNG')
  assert.equal(tile.image.captureEngine, 'firefox-built-in-screenshot')
  assert.equal(tile.image.derivedFromNativeFullPage, true)
  assert.equal(latestSaved().name, 'browser-view-continuation.png')
  assert.equal(latestSaved().mediaType, 'image/png')
  assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
  assert.equal(latestSaved().bytes.byteLength, tile.image.bytes)
  const tileText = renderText('browser_view', tile)
  assert.match(tileText, /^Browser snapshot continuation \(not the full page\): /)
  assert.match(tileText, /Bounded snapshot continuation tile, NOT the full page: PNG/)
  assert.match(tileText, /This is the next unseen tile; earlier tiles are not repeated/)
  assert.match(tileText, /read from the browser's saved original without a new capture or stitching/i)
  expectedY += remainingH
  if (expectedY < search.image.pageHeight) {
    assert.deepEqual(tile.image.nextSlice, { x: 0, y: expectedY, width: tile.image.width, height: Math.min(2048, search.image.pageHeight - expectedY) })
    assert.ok(tile.image.remainingTiles >= 1)
    assert.match(tileText, new RegExp(`Next unseen part: browser_view\\(\\{continuation: true\\}\\) returns pixels x=0\\.\\.${tile.image.width - 1}, y=${expectedY}\\.\\.`))
  } else {
    assert.equal(tile.image.nextSlice, null)
    assert.equal(tile.image.remainingTiles, 0)
    assert.match(tileText, /End of saved page: this was the final unseen tile/)
    assert.match(tileText, new RegExp(`All ${tile.image.pageWidth}x${tile.image.pageHeight}px of the saved page have now been returned across the bounded snapshot tiles`))
  }
  console.log('CONTINUATION firefox', `tile=${tile.image.width}x${tile.image.height}`, `y=${tile.image.regionPixels.y}..${tile.image.regionPixels.y + remainingH - 1}`, 'remaining_after=', tile.image.remainingTiles, 'sha=', sha(latestSaved().bytes))
  tiles.push({ ...tile.image.regionPixels })
}
assert.equal(expectedY, search.image.pageHeight, 'continuation must cover the complete saved page')
assert.equal(tiles.length, Math.ceil(search.image.pageHeight / 2048))
for (let i = 1; i < tiles.length; i++) assert.equal(tiles[i].y, tiles[i - 1].y + tiles[i - 1].height, 'tiles must start exactly after the last shown pixel, without overlap or gap')
assert.ok(lastContinuation)
const savedTileHashes = savedImages.filter((item) => /^(browser-search-snapshot|browser-view-continuation)\.png$/.test(item.name)).map((item) => sha(item.bytes))
assert.equal(new Set(savedTileHashes).size, savedTileHashes.length, 'each delivered tile must contain different pixels')
await assert.rejects(() => run('browser_view', { continuation: true }), /No unseen continuation tile remains/)
await assert.rejects(() => run('browser_view', { continuation: true, region: { x_percent: 0, y_percent: 0, width_percent: 100, height_percent: 10 } }), /do not combine them with scroll, region or zoom/)

// browser_view region still reads any saved native pixel box at source resolution.
const view = await run('browser_view', { region: { x_percent: 5, y_percent: 30, width_percent: 80, height_percent: 20 }, zoom: 1.2 })
assert.equal(view.kind, 'view')
assert.equal(view.pageScaleFactor, 1.3)
assert.equal(view.image.fullPage, false)
assert.equal(view.image.snapshot, false)
assert.equal(view.image.continuation, false)
assert.equal(view.image.selection, 'region')
assert.equal(view.image.captureScope, 'full-page-content')
assert.equal(view.image.croppedFromFullPage, true)
assert.equal(view.image.derivedFromNativeFullPage, true)
assert.equal(view.image.pageHeight, search.image.pageHeight)
assert.equal(view.image.pageWidth, search.image.pageWidth)
assert.equal(view.image.captureEngine, 'firefox-built-in-screenshot')
assert.ok(view.image.height < view.image.pageHeight / 2)
assert.ok(view.image.width < view.image.pageWidth)
assert.equal(view.image.zoom, 1.2)
assert.equal(view.image.mediaType, 'image/png')
assert.equal(latestSaved().name, 'browser-view.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
const viewText = renderText('browser_view', view)
assert.match(viewText, /Region from the browser's saved full-page screenshot: output PNG/)
assert.match(viewText, /Pixel box on the saved page/)
assert.match(viewText, /no new capture and no stitching/)
console.log('VIEW firefox region', `${view.image.width}x${view.image.height}`, 'from_page=', `${view.image.pageWidth}x${view.image.pageHeight}`, 'zoom=', view.image.zoom)

// In-page find uses the live viewport and must leave the saved native original intact.
const find = await run('browser_find', { text: 'Bullish', occurrence: 1 })
assert.equal(askCalls, 1, 'stored consent must not prompt again')
assert.equal(find.kind, 'find')
assert.equal(find.match.highlighted, true)
assert.equal(find.match.visible, true)
assert.equal(find.image.highlighted, true)
assert.equal(find.image.captureScope, 'current-browser-window')
assert.equal(find.image.fullPage, undefined)
assert.match(renderText('browser_find', find), /outlined in amber/)
const storedAgain = await run('browser_view', { region: { x_percent: 0, y_percent: 50, width_percent: 100, height_percent: 10 } })
assert.equal(storedAgain.image.pageHeight, search.image.pageHeight, 'browser_find must not replace the saved full-page original')
assert.equal(storedAgain.image.croppedFromFullPage, true)
assert.equal(storedAgain.image.snapshot, false)
console.log('FIND firefox', JSON.stringify(find.match).slice(0, 220), 'image_highlighted=', find.image.highlighted, 'stored_page_height=', storedAgain.image.pageHeight)

// Live viewport fallback is explicit. Then a short page returns its whole native
// PNG automatically because it fits within both 2048px sides.
const exampleViewport = await run('browser_fetch', { url: 'https://example.org/', browser: 'firefox', full_page: false })
assert.equal(exampleViewport.kind, 'fetch')
assert.equal(exampleViewport.image.fullPage, undefined)
assert.equal(exampleViewport.image.snapshot, undefined)
assert.equal(exampleViewport.image.captureScope, 'current-browser-window')
assert.ok(exampleViewport.image.width >= 1400 && exampleViewport.image.width <= 1500)
assert.ok(exampleViewport.image.height >= 880 && exampleViewport.image.height <= 930)
assert.equal(latestSaved().name, 'browser-fetch.png')
const scrolled = await run('browser_view', { scroll: 'top', pages: 1 })
assert.equal(scrolled.image.captureScope, 'current-browser-window')
assert.equal(scrolled.image.fullPage, undefined)
console.log('VIEWPORT fallback firefox', `${exampleViewport.image.width}x${exampleViewport.image.height}`, 'scope=', scrolled.image.captureScope)

const smallStart = Date.now()
const small = await run('browser_fetch', { url: 'https://example.com/', browser: 'firefox' })
assert.equal(small.ok, true)
assert.equal(small.kind, 'fetch')
assert.equal(small.session.browser, 'firefox')
assert.equal(small.image.fullPage, true, 'a native page within 2048px on both sides returns whole by default')
assert.equal(small.image.snapshot, undefined)
assert.equal(small.image.selection, 'auto-full')
assert.equal(small.image.defaultLimitPx, 2048)
assert.equal(small.image.format, 'PNG')
assert.equal(small.image.mediaType, 'image/png')
assert.equal(small.image.browserNative, true)
assert.equal(small.image.stitchedByHost, false)
assert.equal(small.image.captureEngine, 'firefox-built-in-screenshot')
assert.ok(small.image.width >= 1400 && small.image.width <= 1500)
assert.ok(small.image.height > 500 && small.image.height <= 2048, 'Example Domain is a genuinely short page')
assert.equal(latestSaved().name, 'browser-fetch-fullpage.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
assert.equal(latestSaved().bytes.byteLength, small.image.bytes)
const smallText = renderText('browser_fetch', small)
assert.match(smallText, /^Real-browser page: /)
assert.match(smallText, new RegExp(`Full-page screenshot ${small.image.width}x${small.image.height}px, rendered and saved by Firefox's built-in Screenshot command \\(Save full page\\)`))
assert.match(smallText, /fits within the 2048px automatic limit in both width and height, so the whole native image is returned by default/)
assert.match(smallText, /The plugin did not stitch it/)
assert.doesNotMatch(smallText, /NOT the full page/)
console.log('FETCH firefox short => FULL', small.session.title, `${small.image.width}x${small.image.height}`, small.image.format, 'selection=', small.image.selection, 'ms=', Date.now() - smallStart)

const smallAgain = await run('browser_view', {})
assert.equal(smallAgain.image.fullPage, true)
assert.equal(smallAgain.image.selection, 'auto-full')
assert.equal(smallAgain.image.width, small.image.width)
assert.equal(smallAgain.image.height, small.image.height)
assert.equal(latestSaved().name, 'browser-view-fullpage.png')
await assert.rejects(() => run('browser_view', { continuation: true }), /No unseen continuation tile remains/)
console.log('VIEW firefox saved short whole', `${smallAgain.image.width}x${smallAgain.image.height}`)

// Whole-page opt-in upfront: explicit full_page:true returns the entire native
// PNG even though it is much taller than 2048px. It is not a snapshot.
const wholeStart = Date.now()
const articleUrl = 'https://en.wikipedia.org/wiki/Web_browser'
const firefoxWhole = await run('browser_fetch', { url: articleUrl, browser: 'firefox', full_page: true })
assert.equal(firefoxWhole.ok, true)
assert.equal(firefoxWhole.kind, 'fetch')
assert.equal(firefoxWhole.image.fullPage, true)
assert.equal(firefoxWhole.image.snapshot, undefined)
assert.equal(firefoxWhole.image.selection, 'explicit-full')
assert.equal(firefoxWhole.image.captureEngine, 'firefox-built-in-screenshot')
assert.equal(firefoxWhole.image.browserNative, true)
assert.equal(firefoxWhole.image.stitchedByHost, false)
assert.equal(firefoxWhole.image.format, 'PNG')
assert.equal(firefoxWhole.image.mediaType, 'image/png')
assert.ok(firefoxWhole.image.width >= 1400 && firefoxWhole.image.width <= 1500)
assert.ok(firefoxWhole.image.height > 6000, 'Wikipedia article must be captured whole by Firefox explicit opt-in')
assert.equal(latestSaved().name, 'browser-fetch-fullpage.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
assert.equal(latestSaved().bytes.byteLength, firefoxWhole.image.bytes)
const ffWholeText = renderText('browser_fetch', firefoxWhole)
assert.match(ffWholeText, new RegExp(`Full-page screenshot ${firefoxWhole.image.width}x${firefoxWhole.image.height}px`))
assert.match(ffWholeText, /Returned whole because full_page:true was requested explicitly; this is not a snapshot/)
assert.match(ffWholeText, /Very tall images may be normalized or downscaled for display/)
assert.match(ffWholeText, /The plugin did not stitch it/)
console.log('FETCH firefox wiki => EXPLICIT FULL', firefoxWhole.session.title, `${firefoxWhole.image.width}x${firefoxWhole.image.height}`, firefoxWhole.image.format, 'bytes=', firefoxWhole.image.bytes, 'ms=', Date.now() - wholeStart)

// With no arguments a saved oversized page must still not come back whole.
const boundedAgain = await run('browser_view', {})
assert.equal(boundedAgain.image.fullPage, false)
assert.equal(boundedAgain.image.snapshot, true)
assert.equal(boundedAgain.image.autoSnapshot, true)
assert.equal(boundedAgain.image.width, firefoxWhole.image.width)
assert.equal(boundedAgain.image.height, 2048)
assert.equal(boundedAgain.image.nextSlice, null)
assert.equal(boundedAgain.image.allPartsAlreadyReturned, true)
assert.equal(latestSaved().name, 'browser-view-snapshot.png')
const boundedAgainText = renderText('browser_view', boundedAgain)
assert.match(boundedAgainText, /^Browser snapshot \(not the full page\): /)
assert.match(boundedAgainText, /No unseen continuation remains/)
assert.match(boundedAgainText, /already returned earlier in this session/)
assert.doesNotMatch(boundedAgainText, /End of saved page: this was the final unseen tile/)
await assert.rejects(() => run('browser_view', { continuation: true }), /No unseen continuation tile remains/)
console.log('VIEW firefox oversized no-args => BOUNDED', `${boundedAgain.image.width}x${boundedAgain.image.height}`, 'saved_page=', `${boundedAgain.image.pageWidth}x${boundedAgain.image.pageHeight}`)

// Width policy: Firefox natively saves this 3000 CSS px fixture wider than
// 2048px. Default shows x=0..2047 only; the single continuation shows the
// right remainder starting at x=2048 with no repeated columns.
const wide = await run('browser_fetch', { url: wideFixtureUrl, browser: 'firefox' })
assert.equal(wide.ok, true)
assert.equal(wide.session.browser, 'firefox')
assert.equal(wide.image.fullPage, false, 'saved native width above 2048px must not be returned whole by default')
assert.equal(wide.image.snapshot, true)
assert.equal(wide.image.autoSnapshot, true)
assert.equal(wide.image.continuation, false)
assert.equal(wide.image.captureEngine, 'firefox-built-in-screenshot')
assert.equal(wide.image.sourceFormat, 'PNG')
assert.equal(wide.image.format, 'PNG')
assert.ok(wide.image.pageWidth > 2048, 'native Firefox capture of the wide fixture must exceed 2048px in width')
assert.ok(wide.image.pageHeight > 500 && wide.image.pageHeight <= 2048, 'wide fixture fits the limit in height but not width')
assert.equal(wide.image.width, 2048)
assert.equal(wide.image.height, wide.image.pageHeight)
assert.deepEqual(wide.image.regionPixels, { x: 0, y: 0, width: 2048, height: wide.image.pageHeight })
assert.deepEqual(wide.image.nextSlice, { x: 2048, y: 0, width: wide.image.pageWidth - 2048, height: wide.image.pageHeight })
assert.equal(wide.image.remainingTiles, 1)
assert.equal(latestSaved().name, 'browser-fetch-snapshot.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
const wideText = renderText('browser_fetch', wide)
assert.match(wideText, /exceeds the 2048px limit in width\./)
assert.match(wideText, new RegExp(`browser_view\\(\\{continuation: true\\}\\) returns pixels x=2048\\.\\.${wide.image.pageWidth - 1}, y=0\\.\\.${wide.image.pageHeight - 1} \\(${wide.image.pageWidth - 2048}x${wide.image.pageHeight}px\\)`))
console.log('FETCH firefox wide => SNAPSHOT', `${wide.image.width}x${wide.image.height}`, `saved_page=${wide.image.pageWidth}x${wide.image.pageHeight}`, 'next_x=2048', 'remaining=', wide.image.remainingTiles)

const wideContinuation = await run('browser_view', { continuation: true })
assert.equal(wideContinuation.image.snapshot, true)
assert.equal(wideContinuation.image.continuation, true)
assert.equal(wideContinuation.image.width, wide.image.pageWidth - 2048)
assert.equal(wideContinuation.image.height, wide.image.pageHeight)
assert.deepEqual(wideContinuation.image.regionPixels, { x: 2048, y: 0, width: wide.image.pageWidth - 2048, height: wide.image.pageHeight })
assert.equal(wideContinuation.image.pageWidth, wide.image.pageWidth)
assert.equal(wideContinuation.image.pageHeight, wide.image.pageHeight)
assert.equal(wideContinuation.image.nextSlice, null)
assert.equal(wideContinuation.image.remainingTiles, 0)
assert.equal(latestSaved().name, 'browser-view-continuation.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
const wideContinuationText = renderText('browser_view', wideContinuation)
assert.match(wideContinuationText, new RegExp(`Shown pixels: x=2048\\.\\.${wide.image.pageWidth - 1}, y=0\\.\\.${wide.image.pageHeight - 1}\\.`))
assert.match(wideContinuationText, /End of saved page: this was the final unseen tile/)
assert.equal(sha(latestSaved().bytes) === sha(savedImages.find((item) => item.name === 'browser-fetch-snapshot.png' && item.bytes.length === wide.image.bytes).bytes), false)
console.log('CONTINUATION firefox wide', `${wideContinuation.image.width}x${wideContinuation.image.height}`, 'x=2048..' + (wide.image.pageWidth - 1), 'y=0..' + (wide.image.pageHeight - 1), 'sha=', sha(latestSaved().bytes))
await assert.rejects(() => run('browser_view', { continuation: true }), /No unseen continuation tile remains/)

// Edge: tall Wikipedia article. Edge natively saves JPEG, but the default output
// is only the bounded PNG snapshot cropped from that saved original.
const edgeStart = Date.now()
const edge = await run('browser_fetch', { url: articleUrl, browser: 'edge' })
assert.equal(edge.ok, true)
assert.equal(edge.kind, 'fetch')
assert.equal(edge.session.browser, 'edge')
assert.equal(edge.image.fullPage, false)
assert.equal(edge.image.snapshot, true)
assert.equal(edge.image.autoSnapshot, true)
assert.equal(edge.image.continuation, false)
assert.equal(edge.image.selection, 'auto-snapshot')
assert.equal(edge.image.captureEngine, 'edge-web-capture')
assert.equal(edge.image.sourceFormat, 'JPEG')
assert.equal(edge.image.sourceMediaType, 'image/jpeg')
assert.equal(edge.image.format, 'PNG')
assert.equal(edge.image.mediaType, 'image/png')
assert.equal(edge.image.browserNative, false)
assert.equal(edge.image.derivedFromNativeFullPage, true)
assert.equal(edge.image.croppedFromFullPage, true)
assert.equal(edge.image.stitchedByHost, false)
assert.ok(edge.image.width >= 1200 && edge.image.width <= 1500)
assert.equal(edge.image.height, 2048)
assert.equal(edge.image.pageWidth, edge.image.width)
assert.ok(edge.image.pageHeight > 6000, 'Wikipedia article must be much taller than the Edge viewport; Edge must save the entire document natively')
assert.deepEqual(edge.image.regionPixels, { x: 0, y: 0, width: edge.image.width, height: 2048 })
assert.deepEqual(edge.image.nextSlice, { x: 0, y: 2048, width: edge.image.width, height: 2048 })
assert.ok(edge.image.remainingTiles >= 2)
assert.equal(latestSaved().name, 'browser-fetch-snapshot.png')
assert.equal(latestSaved().mediaType, 'image/png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature), 'Edge default snapshot is the PNG cropped from native JPEG')
assert.equal(latestSaved().bytes.byteLength, edge.image.bytes)
const edgeText = renderText('browser_fetch', edge)
assert.match(edgeText, /^Browser snapshot \(not the full page\): /)
assert.match(edgeText, /Bounded snapshot, NOT the full page: PNG/)
assert.match(edgeText, /Source: Microsoft Edge's built-in Web capture \(Capture full page\)/)
assert.match(edgeText, /Saved source format: JPEG/)
assert.match(edgeText, /exceeds the 2048px limit in height/)
assert.match(edgeText, /plugin cropped this tile and did not stitch it/)
assert.match(edgeText, /browser_view\(\{continuation: true\}\) returns pixels/)
console.log('FETCH edge tall => SNAPSHOT', edge.session.title, `shown=${edge.image.width}x${edge.image.height}`, `page=${edge.image.pageWidth}x${edge.image.pageHeight}`, 'source=JPEG output=PNG bytes=', edge.image.bytes, 'ms=', Date.now() - edgeStart)

const edgeContinuation = await run('browser_view', { continuation: true })
assert.equal(edgeContinuation.kind, 'view')
assert.equal(edgeContinuation.session.browser, 'edge')
assert.equal(edgeContinuation.image.fullPage, false)
assert.equal(edgeContinuation.image.snapshot, true)
assert.equal(edgeContinuation.image.continuation, true)
assert.equal(edgeContinuation.image.width, edge.image.width)
assert.equal(edgeContinuation.image.height, 2048)
assert.deepEqual(edgeContinuation.image.regionPixels, { x: 0, y: 2048, width: edge.image.width, height: 2048 })
assert.equal(edgeContinuation.image.pageHeight, edge.image.pageHeight)
assert.equal(edgeContinuation.image.captureEngine, 'edge-web-capture')
assert.equal(edgeContinuation.image.sourceFormat, 'JPEG')
assert.deepEqual(edgeContinuation.image.nextSlice, { x: 0, y: 4096, width: edge.image.width, height: 2048 })
assert.equal(edgeContinuation.image.remainingTiles, Math.ceil(edge.image.pageHeight / 2048) - 2)
assert.equal(latestSaved().name, 'browser-view-continuation.png')
assert.equal(latestSaved().mediaType, 'image/png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
const edgeContinuationText = renderText('browser_view', edgeContinuation)
assert.match(edgeContinuationText, /^Browser snapshot continuation \(not the full page\): /)
assert.match(edgeContinuationText, /Source: Microsoft Edge's built-in Web capture \(Capture full page\)/)
assert.match(edgeContinuationText, /Saved source format: JPEG/)
assert.match(edgeContinuationText, /y=2048\.\.4095/)
assert.match(edgeContinuationText, /Next unseen part/)
assert.equal(sha(latestSaved().bytes) === sha(savedImages.find((item) => item.name === 'browser-fetch-snapshot.png').bytes), false)
console.log('CONTINUATION edge', `${edgeContinuation.image.width}x${edgeContinuation.image.height}`, 'y=2048..4095', 'next_y=', edgeContinuation.image.nextSlice.y, 'remaining_after=', edgeContinuation.image.remainingTiles)

const edgeRegion = await run('browser_view', { region: { x_percent: 0, y_percent: 30, width_percent: 100, height_percent: 12 }, zoom: 1 })
assert.equal(edgeRegion.kind, 'view')
assert.equal(edgeRegion.session.browser, 'edge')
assert.equal(edgeRegion.image.snapshot, false)
assert.equal(edgeRegion.image.selection, 'region')
assert.equal(edgeRegion.image.croppedFromFullPage, true)
assert.equal(edgeRegion.image.derivedFromNativeFullPage, true)
assert.equal(edgeRegion.image.captureEngine, 'edge-web-capture')
assert.equal(edgeRegion.image.sourceMediaType, 'image/jpeg')
assert.equal(edgeRegion.image.pageWidth, edge.image.pageWidth)
assert.equal(edgeRegion.image.pageHeight, edge.image.pageHeight)
assert.equal(edgeRegion.image.zoom, 1)
assert.equal(edgeRegion.image.width, edge.image.width)
assert.equal(edgeRegion.image.height, Math.round(edge.image.pageHeight * 0.12))
assert.equal(edgeRegion.image.mediaType, 'image/png')
assert.equal(latestSaved().name, 'browser-view.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
assert.match(renderText('browser_view', edgeRegion), /Region from the browser's saved full-page screenshot: output PNG/)
console.log('VIEW edge region', `${edgeRegion.image.width}x${edgeRegion.image.height}`, 'from_page=', `${edgeRegion.image.pageWidth}x${edgeRegion.image.pageHeight}`, 'source=JPEG output=PNG')

// Explicit whole saved original after snapshots: native bytes, not re-encoded.
const edgeWhole = await run('browser_view', { full_page: true })
assert.equal(edgeWhole.kind, 'view')
assert.equal(edgeWhole.image.fullPage, true)
assert.equal(edgeWhole.image.snapshot, undefined)
assert.equal(edgeWhole.image.selection, 'explicit-full')
assert.equal(edgeWhole.image.captureEngine, 'edge-web-capture')
assert.equal(edgeWhole.image.browserNative, true)
assert.equal(edgeWhole.image.stitchedByHost, false)
assert.equal(edgeWhole.image.format, 'JPEG')
assert.equal(edgeWhole.image.mediaType, 'image/jpeg')
assert.equal(edgeWhole.image.width, edge.image.pageWidth)
assert.equal(edgeWhole.image.height, edge.image.pageHeight)
assert.equal(latestSaved().name, 'browser-view-fullpage.jpg')
assert.equal(latestSaved().mediaType, 'image/jpeg')
assert.equal(latestSaved().bytes[0], 0xff)
assert.equal(latestSaved().bytes[1], 0xd8)
assert.equal(latestSaved().bytes[2], 0xff, 'native Edge file must be a real JPEG')
assert.equal(latestSaved().bytes.byteLength, edgeWhole.image.bytes)
const edgeWholeText = renderText('browser_view', edgeWhole)
assert.match(edgeWholeText, new RegExp(`Full-page screenshot ${edgeWhole.image.width}x${edgeWhole.image.height}px, rendered and saved by Microsoft Edge's built-in Web capture \\(Capture full page\\)`))
assert.match(edgeWholeText, /Returned whole because full_page:true was requested explicitly; this is not a snapshot/)
assert.match(edgeWholeText, /Saved format: JPEG/)
assert.match(edgeWholeText, /The plugin did not stitch it/)
await assert.rejects(() => run('browser_view', { continuation: true }), /No unseen continuation tile remains/)
console.log('VIEW edge whole saved', `${edgeWhole.image.width}x${edgeWhole.image.height}`, edgeWhole.image.format, 'bytes=', edgeWhole.image.bytes, 'sha=', sha(latestSaved().bytes))

// A second native capture in the same Edge instance checks editor cleanup.
// Explicit upfront opt-in on browser_search returns the whole native JPEG.
const edgeAgain = await run('browser_search', { query: 'OpenAI', browser: 'edge', full_page: true })
assert.equal(edgeAgain.ok, true)
assert.equal(edgeAgain.kind, 'search')
assert.equal(edgeAgain.session.browser, 'edge')
assert.equal(edgeAgain.image.captureEngine, 'edge-web-capture')
assert.equal(edgeAgain.image.fullPage, true)
assert.equal(edgeAgain.image.snapshot, undefined)
assert.equal(edgeAgain.image.selection, 'explicit-full')
assert.equal(edgeAgain.image.format, 'JPEG')
assert.equal(edgeAgain.image.mediaType, 'image/jpeg')
assert.ok(edgeAgain.image.width >= 1200 && edgeAgain.image.width <= 1500)
assert.ok(edgeAgain.image.height > 2048, 'Google results are taller than the snapshot limit, so explicit opt-in is what returns them whole')
assert.ok(edgeAgain.results.length >= 3, 'Edge search should still expose results after native capture')
assert.equal(latestSaved().name, 'browser-search-fullpage.jpg')
assert.equal(latestSaved().bytes[0], 0xff)
assert.equal(latestSaved().bytes[1], 0xd8)
assert.match(renderText('browser_search', edgeAgain), /Returned whole because full_page:true was requested explicitly; this is not a snapshot/)
assert.match(renderText('browser_search', edgeAgain), /Saved format: JPEG/)
console.log('SEARCH edge explicit whole', edgeAgain.session.title, `${edgeAgain.image.width}x${edgeAgain.image.height}`, edgeAgain.image.format, 'results=', edgeAgain.results.length)

// Revocation: deleting the file makes the next call ask again. Here the mock user declines.
rmSync(consentFile)
answerLabel = 'Отклонить'
const askBeforeDenial = askCalls
await assert.rejects(
  () => run('browser_view', {}),
  /did not grant Browser Search consent.*No browser was launched/s,
)
assert.equal(askCalls, askBeforeDenial + 1)
assert.equal(existsSync(consentFile), false, 'denial must not persist consent')
console.log('DENIAL', 'ask_calls=', askCalls, 'consent_file_exists=', existsSync(consentFile))

const slowest = [...latency].sort((a, b) => b.wallMs - a.wallMs).slice(0, 6)
console.log('LATENCY_MS successful_calls=', latency.length, 'max=', Math.max(...latency.map((item) => item.wallMs)), 'slowest=', slowest.map((item) => `${item.name}:${item.wallMs}(host ${item.hostMs})`).join(', '))
fixture.close()
await disposer()
await new Promise((r) => setTimeout(r, 5500))
rmSync(testHome, { recursive: true, force: true })
console.log('DISPOSED total_seconds=', Math.round((Date.now() - started) / 1000))
