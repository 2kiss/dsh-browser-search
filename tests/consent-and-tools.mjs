// Integration test with a mock DSH UI answerer. Uses its own temporary DSH_HOME
// and never writes the real user's consent file. Requires Windows, installed
// Firefox and Microsoft Edge, and network access for live pages.
//
// These tests verify that full-page images come from the browsers' own
// screenshot features: Firefox built-in Screenshot and Edge Web capture.
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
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

assert.deepEqual([...tools.keys()].sort(), ['browser_fetch', 'browser_find', 'browser_search', 'browser_search_doctor', 'browser_view'])
assert.match(ctx.guide.text, /use them for web lookups/)
assert.match(ctx.guide.text, /Firefox renders and saves it with its built-in Screenshot command/)
assert.match(ctx.guide.text, /Microsoft Edge renders and saves it with its built-in Web capture/)
assert.match(ctx.guide.text, /does not stitch/)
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

const before = await doctor()
assert.equal(before.version, '0.3.0-alpha.4')
assert.equal(before.fullPage.firefox.includes('Save full page'), true)
assert.equal(before.fullPage.edge.includes('Capture full page'), true)
assert.equal(before.stitchedByHost, false)
assert.equal(before.clipboardUsed, false)
assert.equal(before.consent.required, true)
assert.equal(before.consent.granted, false)
assert.equal(before.running, null)
assert.equal(askCalls, 0, 'doctor must not request consent or launch a browser')
console.log('DOCTOR', before.version, 'installed=', Object.entries(before.browsers).filter(([, value]) => value.installed).map(([key]) => key).join('+'), 'consent_granted=', before.consent.granted, 'fullPage=', Object.keys(before.fullPage).filter((key) => before.fullPage[key]).join('+'))

// Firefox: live Google search rendered and saved by Firefox's own Screenshot UI.
const searchStart = Date.now()
const search = await tools.get('browser_search').execute({ query: "aaii index it's", browser: 'firefox' }, exec)
assert.equal(askCalls, 1, 'consent must be asked exactly once before launch')
assert.equal(prompt.questions[0].id, 'browser-search-consent-v1')
assert.ok(prompt.questions[0].options.some((o) => o.label === 'Разрешить'))
const consentFile = join(testHome, 'browser-search', 'consent.json')
assert.ok(existsSync(consentFile), 'positive answer must be persisted')
assert.equal(JSON.parse(readFileSync(consentFile, 'utf8')).granted, true)
assert.equal(search.ok, true)
assert.equal(search.kind, 'search')
assert.equal(search.pageScaleFactor, 1.3)
assert.equal(search.image.fullPage, true)
assert.equal(search.image.contentOnly, true)
assert.equal(search.image.captureScope, 'full-page-content')
assert.equal(search.image.captureEngine, 'firefox-built-in-screenshot')
assert.equal(search.image.browserNative, true)
assert.equal(search.image.stitchedByHost, false)
assert.equal(search.image.format, 'PNG')
assert.equal(search.image.mediaType, 'image/png')
assert.ok(search.image.width >= 1400 && search.image.width <= 1500, 'Firefox full-page width should come from its dedicated profile renderer')
assert.ok(search.image.height > 1000, 'Google results must extend beyond a single viewport; browser must capture the full document')
assert.ok(search.results.length >= 5, 'search should expose results from the accessibility tree')
assert.equal(latestSaved().mediaType, 'image/png')
assert.equal(latestSaved().name, 'browser-search-fullpage.png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature), 'native Firefox file must be a real PNG')
assert.equal(latestSaved().bytes.byteLength, search.image.bytes)
const searchBlocks = tools.get('browser_search').output.render({}, search)
assert.equal(searchBlocks[0].type, 'image')
assert.equal(searchBlocks[0].attachment.attachmentId, 'att_test_1')
assert.equal(searchBlocks[1].type, 'text')
assert.match(searchBlocks[1].text, /Full-page screenshot \d+x\d+px, rendered and saved by Firefox's built-in Screenshot command \(Save full page\)/)
assert.match(searchBlocks[1].text, /The plugin did not stitch it/)
console.log('SEARCH firefox', search.session.title, `${search.image.width}x${search.image.height}`, search.image.format, 'results=', search.results.length, 'consent_calls=', askCalls, 'ms=', Date.now() - searchStart)

const after = await doctor()
assert.equal(after.consent.granted, true)
assert.equal(after.running.browser, 'firefox')

// browser_view reads the saved native image; it does not scroll or assemble captures.
const view = await tools.get('browser_view').execute({ region: { x_percent: 5, y_percent: 30, width_percent: 80, height_percent: 20 }, zoom: 1.2 }, exec)
assert.equal(view.kind, 'view')
assert.equal(view.pageScaleFactor, 1.3)
assert.equal(view.image.fullPage, false)
assert.equal(view.image.captureScope, 'full-page-content')
assert.equal(view.image.croppedFromFullPage, true)
assert.equal(view.image.derivedFromNativeFullPage, true)
assert.equal(view.image.pageHeight, search.image.height)
assert.equal(view.image.pageWidth, search.image.width)
assert.equal(view.image.captureEngine, 'firefox-built-in-screenshot')
assert.ok(view.image.height < view.image.pageHeight / 2)
assert.ok(view.image.width < view.image.pageWidth)
assert.equal(view.image.zoom, 1.2)
assert.equal(view.image.mediaType, 'image/png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
const viewBlocks = tools.get('browser_view').output.render({}, view)
assert.match(viewBlocks[1].text, /Region from the browser's saved full-page screenshot/)
assert.match(viewBlocks[1].text, /croppedFromFullPage|Pixel box on the saved page/)
console.log('VIEW firefox region', `${view.image.width}x${view.image.height}`, 'from_page=', `${view.image.pageWidth}x${view.image.pageHeight}`, 'zoom=', view.image.zoom)

// In-page find uses the live viewport and must leave the saved full-page source intact.
const find = await tools.get('browser_find').execute({ text: 'Bullish', occurrence: 1 }, exec)
assert.equal(askCalls, 1, 'stored consent must not prompt again')
assert.equal(find.kind, 'find')
assert.equal(find.match.highlighted, true)
assert.equal(find.match.visible, true)
assert.equal(find.image.highlighted, true)
assert.equal(find.image.captureScope, 'current-browser-window')
assert.equal(find.image.fullPage, undefined)
const findBlocks = tools.get('browser_find').output.render({}, find)
assert.equal(findBlocks[0].type, 'image')
assert.match(findBlocks[1].text, /outlined in amber/)
const storedAgain = await tools.get('browser_view').execute({ region: { x_percent: 0, y_percent: 50, width_percent: 100, height_percent: 10 } }, exec)
assert.equal(storedAgain.image.pageHeight, search.image.height, 'browser_find must not replace the stored full-page screenshot')
assert.equal(storedAgain.image.croppedFromFullPage, true)
console.log('FIND firefox', JSON.stringify(find.match).slice(0, 220), 'image_highlighted=', find.image.highlighted, 'stored_page_height=', storedAgain.image.pageHeight)

// The old live viewport path remains available explicitly for Firefox.
const example = await tools.get('browser_fetch').execute({ url: 'https://example.com/', browser: 'firefox', full_page: false }, exec)
assert.equal(example.kind, 'fetch')
assert.equal(example.image.fullPage, undefined)
assert.equal(example.image.captureScope, 'current-browser-window')
assert.ok(example.image.width >= 1400 && example.image.width <= 1500)
assert.ok(example.image.height >= 880 && example.image.height <= 930)
const scrolled = await tools.get('browser_view').execute({ scroll: 'top', pages: 1 }, exec)
assert.equal(scrolled.image.captureScope, 'current-browser-window')
assert.equal(scrolled.image.fullPage, undefined)
console.log('VIEWPORT fallback firefox', `${example.image.width}x${example.image.height}`, 'scope=', scrolled.image.captureScope)

// Edge: Settings and more > Screenshot > Capture full page > Save, driven through UIA.
const edgeStart = Date.now()
const articleUrl = 'https://en.wikipedia.org/wiki/Web_browser'
const edge = await tools.get('browser_fetch').execute({ url: articleUrl, browser: 'edge' }, exec)
assert.equal(edge.ok, true)
assert.equal(edge.kind, 'fetch')
assert.equal(edge.session.browser, 'edge')
assert.equal(edge.image.fullPage, true)
assert.equal(edge.image.contentOnly, true)
assert.equal(edge.image.captureScope, 'full-page-content')
assert.equal(edge.image.captureEngine, 'edge-web-capture')
assert.equal(edge.image.browserNative, true)
assert.equal(edge.image.stitchedByHost, false)
assert.equal(edge.image.format, 'JPEG')
assert.equal(edge.image.mediaType, 'image/jpeg')
assert.ok(edge.image.width >= 1200 && edge.image.width <= 1500)
assert.ok(edge.image.height > 6000, 'Wikipedia article must be much taller than the Edge viewport; browser must capture the entire document')
assert.equal(latestSaved().mediaType, 'image/jpeg')
assert.equal(latestSaved().name, 'browser-fetch-fullpage.jpg')
assert.equal(latestSaved().bytes[0], 0xff)
assert.equal(latestSaved().bytes[1], 0xd8)
assert.equal(latestSaved().bytes[2], 0xff, 'native Edge file must be a real JPEG')
assert.equal(latestSaved().bytes.byteLength, edge.image.bytes)
const edgeBlocks = tools.get('browser_fetch').output.render({}, edge)
assert.match(edgeBlocks[1].text, /Full-page screenshot \d+x\d+px, rendered and saved by Microsoft Edge's built-in Web capture \(Capture full page\)/)
assert.match(edgeBlocks[1].text, /Saved format: JPEG/)
assert.match(edgeBlocks[1].text, /The plugin did not stitch it/)
console.log('FETCH edge', edge.session.title, `${edge.image.width}x${edge.image.height}`, edge.image.format, 'bytes=', edge.image.bytes, 'ms=', Date.now() - edgeStart)

const edgeRegion = await tools.get('browser_view').execute({ region: { x_percent: 0, y_percent: 30, width_percent: 100, height_percent: 12 }, zoom: 1 }, exec)
assert.equal(edgeRegion.kind, 'view')
assert.equal(edgeRegion.session.browser, 'edge')
assert.equal(edgeRegion.image.croppedFromFullPage, true)
assert.equal(edgeRegion.image.derivedFromNativeFullPage, true)
assert.equal(edgeRegion.image.captureEngine, 'edge-web-capture')
assert.equal(edgeRegion.image.sourceMediaType, 'image/jpeg')
assert.equal(edgeRegion.image.pageWidth, edge.image.width)
assert.equal(edgeRegion.image.pageHeight, edge.image.height)
assert.equal(edgeRegion.image.zoom, 1)
assert.ok(edgeRegion.image.height < edge.image.height / 3)
assert.equal(edgeRegion.image.mediaType, 'image/png')
assert.ok(latestSaved().bytes.subarray(0, 8).equals(pngSignature))
console.log('VIEW edge region', `${edgeRegion.image.width}x${edgeRegion.image.height}`, 'from_page=', `${edgeRegion.image.pageWidth}x${edgeRegion.image.pageHeight}`)

// A second native capture in the same Edge instance checks editor cleanup.
const edgeAgain = await tools.get('browser_search').execute({ query: 'OpenAI', browser: 'edge' }, exec)
assert.equal(edgeAgain.ok, true)
assert.equal(edgeAgain.kind, 'search')
assert.equal(edgeAgain.session.browser, 'edge')
assert.equal(edgeAgain.image.captureEngine, 'edge-web-capture')
assert.equal(edgeAgain.image.fullPage, true)
assert.ok(edgeAgain.image.height > 900, 'Edge search result should be taller than its viewport')
assert.ok(edgeAgain.results.length >= 3, 'Edge search should still expose results after native capture')
assert.equal(latestSaved().mediaType, 'image/jpeg')
assert.equal(latestSaved().bytes[0], 0xff)
console.log('SEARCH edge', edgeAgain.session.title, `${edgeAgain.image.width}x${edgeAgain.image.height}`, 'results=', edgeAgain.results.length)

// Revocation: deleting the file makes the next call ask again. Here the mock user declines.
rmSync(consentFile)
answerLabel = 'Отклонить'
const askBeforeDenial = askCalls
await assert.rejects(
  () => tools.get('browser_view').execute({}, exec),
  /did not grant Browser Search consent.*No browser was launched/s,
)
assert.equal(askCalls, askBeforeDenial + 1)
assert.equal(existsSync(consentFile), false, 'denial must not persist consent')
console.log('DENIAL', 'ask_calls=', askCalls, 'consent_file_exists=', existsSync(consentFile))

await disposer()
await new Promise((r) => setTimeout(r, 5500))
rmSync(testHome, { recursive: true, force: true })
console.log('DISPOSED total_seconds=', Math.round((Date.now() - started) / 1000))
