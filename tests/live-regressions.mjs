// Live regressions for the issues found in the 0.3.0-alpha.7 audit.
// Exercises the registered tools, real Google, real Firefox and real Edge.
// Windows, both browsers and network access are required.
//
//   node tests/live-regressions.mjs
//
// The test uses a temporary DSH_HOME, a mock consent card and a mock
// attachment store. It never writes the real consent file.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const testHome = mkdtempSync(join(tmpdir(), 'browser-search-live-regression-'))
process.env.DSH_HOME = testHome
// Force the whole-page attachment limit below the local tall fixture's native
// size. The response must stay readable at 1:1 instead of becoming a tiny
// downscaled thumbnail.
process.env.DSH_BROWSER_SEARCH_WHOLE_IMAGE_MAX_PIXELS = '2000000'
delete process.env.DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS
delete process.env.DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB

const { apply } = await import(pathToFileURL(resolve('plugins/browser-search/index.js')).href)

const tools = new Map()
const savedImages = []
let disposer
let askCalls = 0
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  attachments: {
    async saveImage({ data, mediaType, name }) {
      const bytes = Buffer.from(data)
      savedImages.push({ bytes, mediaType, name })
      return { attachmentId: `att_live_${savedImages.length}`, mediaType, bytes: bytes.byteLength, name }
    },
  },
  userQuestions: {
    async ask(request) {
      askCalls++
      return { answers: [{ id: request.questions[0].id, selected: ['Разрешить'] }] }
    },
  },
  systemPrompt: { section(definition) { ctx.guide = definition; return () => {} } },
  effect(fn) { disposer = fn() },
}
apply(ctx)

const tallHeight = 12000
const fixture = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (new URL(request.url, 'http://127.0.0.1').pathname === '/tall') {
    response.end(`<!doctype html><meta charset="utf-8"><title>Tall readable fixture</title>
<style>html,body{margin:0;font:24px sans-serif}header{height:80px;padding:20px;background:#fde68a}main{height:${tallHeight}px;background:repeating-linear-gradient(#eef2ff 0 120px,#c7d2fe 120px 122px)}footer{height:80px;padding:20px;background:#0e7490;color:white}</style>
<header>Tall readable fixture ${tallHeight} CSS px</header><main><h1 style="margin:40px">Top of tall page</h1></main><footer>End of tall fixture</footer>`)
    return
  }
  response.end('<!doctype html><meta charset="utf-8"><title>Small fixture</title><p>Small page.</p>')
})
await new Promise((resolveListen) => fixture.listen(0, '127.0.0.1', resolveListen))
fixture.unref()
const tallUrl = `http://127.0.0.1:${fixture.address().port}/tall`
const exec = { agent: { id: 'mock-root' }, signal: new AbortController().signal }
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const call = async (name, args) => {
  const started = Date.now()
  const value = await tools.get(name).execute(args, exec)
  value._wallMs = Date.now() - started
  return value
}
const renderText = (name, value) => tools.get(name).output.render({}, value)[1].text
const log = (...values) => console.log(...values)

const auxiliaryTitle = /^(?:Read more(?:\.\.\.)?|Читать далее|Подробнее|Translate this page|Перевести эту страницу|The web standards movement|Common usage|Web Standards Compliance\.\.\.|Brief history of the web|Web standards key principles|of today's most common web\.\.\.|Why we need web standards|What is the history of web\.\.\.|What are the advantages of\.\.\.|Web Doc|CSS|HTML онлайн|Caniuse|JavaScript)$/i
const googleInternal = /^https:\/\/www\.google\.com\/(?:goto|url|search)\b/i
const resultHost = (title) => {
  const match = /https?:\/\/([^\s›]+)/i.exec(title || '')
  assert.ok(match, `organic title must name its destination site so numbering can be checked: ${title}`)
  return new URL(match[0]).hostname.replace(/^www\./, '').toLowerCase()
}

function assertOrganicSearch(result, browser) {
  assert.equal(result.ok, true, `${browser}: search result must be successful`)
  assert.equal(result.kind, 'search')
  assert.equal(result.session.browser, browser)
  assert.equal(result.navigation.ok, true)
  assert.ok(Array.isArray(result.results))
  // A normal first page has about ten organic results. Before the fix Edge
  // returned 25-29 mixed rows and Firefox returned 11-14 with AI citations.
  assert.ok(result.results.length >= 5 && result.results.length <= 12, `${browser}: expected roughly ten organic results, got ${result.results.length}: ${JSON.stringify(result.results.map((row) => row.title))}`)
  const titles = new Set(), urls = new Set()
  result.results.forEach((row, index) => {
    assert.equal(row.result, index + 1, `${browser}: result numbers must be contiguous`)
    assert.ok(row.title.length > 0 && row.title.length <= 221)
    assert.doesNotMatch(row.title, auxiliaryTitle, `${browser}: auxiliary UI link leaked into results: ${row.title}`)
    // A visible organic block carries its destination URL in the title. The
    // short AI-overview citations ("W3C", "WHATWG", "MDN Web Docs") and
    // related-question fragments do not; auxiliary controls are excluded by
    // the exact label check above.
    assert.match(row.title, /https?:\/\/[^\s›]+/, `${browser}: citation or fragment without a destination URL leaked into results: ${row.title}`)
    assert.match(row.url, /^https:\/\/www\.google\.com\/(?:goto|url)\?/, 'cached result URLs are Google redirects')
    const normalizedTitle = row.title.replace(/\s+/g, ' ').trim().toLowerCase()
    assert.equal(titles.has(normalizedTitle), false, `${browser}: duplicate title ${row.title}`)
    titles.add(normalizedTitle)
    assert.equal(urls.has(row.url), false, `${browser}: duplicate result URL for ${row.title}`)
    urls.add(row.url)
  })
  // The first visible organic block must name a real destination URL, not an
  // AI citation or a "Read more" control. Opening that number is checked
  // against this host below.
  assert.ok(resultHost(result.results[0].title))
  const text = renderText('browser_search', result)
  assert.match(text, /Organic results from the current Google results page/)
  assert.match(text, /AI overview citations, sitelinks, related questions and other auxiliary links are excluded/)
  for (const row of result.results) assert.ok(text.includes(`[${row.result}] ${row.title}`), `${browser}: rendered text must contain visible numbered result ${row.result}`)
  assert.equal(text.split('\n').filter((line) => /^\[\d+\] /.test(line)).length, result.results.length)
}

function assertNoGoogleResidue(value, label) {
  assert.deepEqual(value.results, [], `${label}: a destination page must not inherit the Google results list`)
  for (const link of value.links) {
    assert.doesNotMatch(link.url, /google\.com\/(?:goto|url|search)\b/i, `${label}: leftover Google link ${link.title}`)
    assert.doesNotMatch(link.title, /^(?:Add-ons for Firefox|YouTube|Reddit|Wikipedia|Главная страница Google|Войти|Картинки|Новости|Покупки|Видео)$/i, `${label}: browser chrome or hidden new-tab shortcut leaked into links: ${link.title}`)
  }
  assert.equal(value.tab.resultCount, 0, `${label}: page tab must report zero search results`)
  assert.equal(value.tabs.find((tab) => tab.id === value.tab.id).resultCount, 0)
}

let failed = false
try {
  assert.equal(askCalls, 0)
  assert.ok(tools.has('browser_search'))
  const consent = await call('browser_search_doctor', {})
  assert.equal(consent.consent.granted, false, 'doctor itself must not write consent')

  // -------------------------------------------------------------------------
  // 1. Organic numbering in both real browsers. Firefox is first so its live
  // search also seeds the warm-navigation regression below.
  // -------------------------------------------------------------------------
  const firefoxSearch = await call('browser_search', { query: 'web browser standards', browser: 'firefox' })
  assert.equal(askCalls, 1)
  assertOrganicSearch(firefoxSearch, 'firefox')
  const firefoxCount = firefoxSearch.results.length
  const knownDestination = (title) => ['w3.org', 'proxywing.com', 'developer.mozilla.org', 'en.wikipedia.org'].includes(resultHost(title))
  const firefoxPick = Math.max(1, firefoxSearch.results.findIndex((row) => knownDestination(row.title)) + 1)
  log('ORGANIC firefox', firefoxCount, firefoxSearch.results.map((row) => `#${row.result} ${row.title.slice(0, 58)}`).join(' | '))

  // -------------------------------------------------------------------------
  // 2. Warm Firefox: search -> open organic result #1 -> direct navigation to
  // another site. Old Google Documents stay in the UIA tree as offscreen
  // nodes; neither results, links nor tab.resultCount may show them.
  // -------------------------------------------------------------------------
  const opened = await call('browser_fetch', { result: firefoxPick, browser: 'firefox' })
  assert.equal(opened.kind, 'fetch')
  assert.equal(opened.session.browser, 'firefox')
  assert.equal(opened.tab.id, 'page-1')
  assert.equal(opened.navigation.ok, true, `opening Firefox organic #1 should navigate: ${JSON.stringify(opened.navigation)}`)
  assertNoGoogleResidue(opened, 'Firefox opened organic #1')
  // The first returned row must open the site printed in that row's title.
  // This fails for the old AI-overview citations, which were numbered ahead
  // of the visible organic block.
  assert.equal(new URL(opened.navigation.finalUrl).hostname.replace(/^www\./, '').toLowerCase(), resultHost(firefoxSearch.results[firefoxPick - 1].title), `Firefox organic #${firefoxPick} must open the site shown in its title, landed on ${opened.navigation.finalUrl}`)
  log(`OPEN firefox organic #${firefoxPick} ->`, opened.navigation.finalUrl, JSON.stringify(opened.session.title.slice(0, 80)))

  const warmDirect = await call('browser_fetch', { url: 'https://example.org/', browser: 'firefox' })
  assert.equal(warmDirect.kind, 'fetch')
  assert.equal(warmDirect.session.browser, 'firefox')
  assert.equal(warmDirect.navigation.ok, true)
  assert.equal(new URL(warmDirect.navigation.finalUrl).hostname, 'example.org')
  assertNoGoogleResidue(warmDirect, 'warm Firefox direct Example Domain')
  assert.deepEqual(warmDirect.links.map((link) => link.title), ['Learn more'], 'only links from the current Example Domain document may be returned')
  assert.match(warmDirect.links[0].url, /^https:\/\/(?:www\.)?iana\.org\//)
  assert.equal(warmDirect.tab.id, 'page-2')
  assert.equal(warmDirect.tabs.find((tab) => tab.id === 'search').resultCount, firefoxCount, 'suspended search tab keeps its own result count')
  const warmText = renderText('browser_fetch', warmDirect)
  assert.match(warmText, /Links exposed by the current page:\n- Learn more: https:\/\/(?:www\.)?iana\.org\//)
  assert.doesNotMatch(warmText, /MDN Web Docs|ProxyWing|Add-ons for Firefox|Главная страница Google/)
  log('WARM firefox page-2', JSON.stringify(warmDirect.links), 'results=', warmDirect.results.length, 'tab.resultCount=', warmDirect.tab.resultCount)

  // -------------------------------------------------------------------------
  // 3. Edge organic numbering and browser forwarding for result:N.
  // -------------------------------------------------------------------------
  const edgeSearch = await call('browser_search', { query: 'web browser standards', browser: 'edge' })
  assertOrganicSearch(edgeSearch, 'edge')
  log('ORGANIC edge', edgeSearch.results.length, edgeSearch.results.map((row) => `#${row.result} ${row.title.slice(0, 58)}`).join(' | '))

  const switchToFirefox = await call('browser_fetch', { url: 'https://example.org/', browser: 'firefox' })
  assert.equal(switchToFirefox.session.browser, 'firefox', 'direct URL fetch must honour browser:firefox')
  assertNoGoogleResidue(switchToFirefox, 'Firefox direct fetch after Edge search')
  const activeBeforeResult = await call('browser_search_doctor', {})
  assert.equal(activeBeforeResult.running.browser, 'firefox')
  assert.equal(activeBeforeResult.resources.liveBrowser, true)
  assert.equal(activeBeforeResult.efficiency.hibernatedSinceLastRequest, false, 'the diagnostic flag must clear after successful live work')

  const edgeResult = await call('browser_fetch', { result: 2, browser: 'edge' })
  assert.equal(edgeResult.kind, 'fetch')
  assert.equal(edgeResult.session.browser, 'edge', 'browser_fetch({result:N, browser:"edge"}) must open the result in Edge even when Firefox was active')
  assert.equal(edgeResult.tab.browser, 'edge')
  assert.equal(edgeResult.tab.role, 'page')
  assert.notEqual(edgeResult.tab.id, 'search')
  assert.equal(edgeResult.navigation.ok, true, `Edge organic #2 should navigate: ${JSON.stringify(edgeResult.navigation)}`)
  assert.equal(new URL(edgeResult.navigation.finalUrl).hostname.replace(/^www\./, '').toLowerCase(), resultHost(edgeSearch.results[1].title), `Edge organic #2 must open the site shown in its title, landed on ${edgeResult.navigation.finalUrl}`)
  log('BROWSER FORWARD result #2 ->', edgeResult.session.browser, edgeResult.navigation.finalUrl, JSON.stringify(edgeResult.session.title.slice(0, 80)))

  // -------------------------------------------------------------------------
  // 4. Browser-native network errors are structured, not ordinary pages.
  // -------------------------------------------------------------------------
  const invalidUrl = 'https://nonexistent-dsh-browser-search-qa.invalid/'
  for (const browser of ['firefox', 'edge']) {
    const failedPage = await call('browser_fetch', { url: invalidUrl, browser })
    assert.equal(failedPage.ok, false, `${browser}: network error must not be reported as ok`)
    assert.equal(failedPage.kind, 'fetch')
    assert.equal(failedPage.session.browser, browser)
    assert.equal(failedPage.navigation.ok, false)
    assert.equal(failedPage.navigation.kind, 'network-error')
    assert.match(failedPage.navigation.error, /^(?:ERR|PR|NS|SEC|SSL|MOZ)_[A-Z0-9_]+$/)
    assert.equal(failedPage.navigation.httpStatus, null)
    assert.deepEqual(failedPage.results, [])
    assert.deepEqual(failedPage.links, [])
    assert.equal(failedPage.tab.resultCount, 0)
    assert.ok(failedPage.attachment?.attachmentId, 'the diagnostic browser error screenshot is still attached')
    assert.ok(latestImage().bytes.length > 1000)
    const text = renderText('browser_fetch', failedPage)
    assert.match(text, /^Browser .*screenshot:/m)
    assert.match(text, new RegExp(`Navigation failed \\(${failedPage.navigation.error}\\)`))
    assert.match(text, /Do not treat this screenshot or its links as page content/)
    log('NETWORK ERROR', browser, failedPage.navigation.error, failedPage.navigation.finalUrl, JSON.stringify(failedPage.session.title))
  }

  // -------------------------------------------------------------------------
  // 5. A huge Firefox whole-page request must stay readable. When the native
  // original exceeds the single-attachment limit, return the first 1:1 tile
  // (never a downscaled thumbnail), report captureFallback, and keep the full
  // original and continuation cursor available.
  // -------------------------------------------------------------------------
  const huge = await call('browser_fetch', { url: tallUrl, browser: 'firefox', full_page: true })
  assert.equal(huge.ok, true, `huge Firefox capture must stay a successful readable result: ${huge.message}`)
  assert.equal(huge.kind, 'fetch')
  assert.equal(huge.session.browser, 'firefox')
  assert.equal(huge.navigation.ok, true)
  assert.equal(huge.session.title, 'Tall readable fixture — Mozilla Firefox')
  assert.equal(huge.image.snapshot, true)
  assert.equal(huge.image.selection, 'bounded-fallback')
  assert.equal(huge.image.autoSnapshot, false)
  assert.equal(huge.image.fullPage, false, 'fallback must not claim the huge original was attached')
  assert.equal(huge.image.downscaledForDelivery, undefined)
  assert.equal(huge.image.mediaType, 'image/png')
  assert.equal(huge.image.format, 'PNG')
  assert.ok(huge.image.width >= 1400 && huge.image.width <= 1500, `first tile keeps full viewport width at 1:1, got ${huge.image.width}`)
  assert.equal(huge.image.height, 2048, 'first tile is the readable top 2048 px, not the whole page squeezed into a thumbnail')
  assert.equal(huge.image.pageWidth, huge.image.width)
  assert.ok(huge.image.pageHeight > tallHeight)
  assert.deepEqual(huge.image.nextSlice, { x: 0, y: 2048, width: huge.image.width, height: Math.min(2048, huge.image.pageHeight - 2048) })
  assert.equal(huge.captureFallback.used, true)
  assert.equal(huge.captureFallback.kind, 'bounded-preview')
  assert.equal(huge.captureFallback.reason, 'whole-image-pixel-limit')
  assert.equal(huge.captureFallback.requestedFullPage, true)
  assert.equal(huge.captureFallback.originalWidth, huge.image.pageWidth)
  assert.equal(huge.captureFallback.originalHeight, huge.image.pageHeight)
  assert.ok(huge.captureFallback.originalBytes > 10000)
  assert.equal(huge.captureFallback.maxPixels, 2_000_000)
  assert.equal(huge.captureFallback.originalFormat, 'PNG')
  assert.match(huge.captureFallback.message, /readable 1:1 bounded preview is returned instead; the saved original is unchanged/)
  const fallbackImage = latestImage()
  assert.equal(fallbackImage.mediaType, 'image/png')
  assert.equal(fallbackImage.name, 'browser-fetch-snapshot.png')
  assert.ok(fallbackImage.bytes.subarray(0, 8).equals(pngSignature))
  assert.equal(fallbackImage.bytes.length, huge.image.bytes)
  assert.equal(huge.attachment.bytes, huge.image.bytes)
  const hugeText = renderText('browser_fetch', huge)
  assert.match(hugeText, /^Browser snapshot \(not the full page\): /)
  assert.match(hugeText, /Bounded snapshot, not the full page: PNG 1445x2048 px cropped at 1:1/)
  assert.match(hugeText, /Whole-page attachment fallback: /)
  assert.match(hugeText, /Read it in readable 1:1 tiles with browser_view\(\{continuation: true\}\)/)
  assert.match(hugeText, new RegExp(`The saved original is ${huge.image.pageWidth}x${huge.image.pageHeight} px`))
  assert.doesNotMatch(hugeText, /delivery copy|downscaled|Full-page screenshot 300x/i)
  assert.doesNotMatch(hugeText, /Navigation failed/)
  log('HUGE firefox full_page => readable bounded fallback', `${huge.image.width}x${huge.image.height}`, 'of', `${huge.image.pageWidth}x${huge.image.pageHeight}`, 'bytes=', huge.image.bytes, 'fallback=', huge.captureFallback.reason, 'wall_ms=', huge._wallMs)

  const sourceRegion = await call('browser_view', { region: { x_percent: 0, y_percent: 50, width_percent: 100, height_percent: 1 }, zoom: 1 })
  assert.equal(sourceRegion.ok, true)
  assert.equal(sourceRegion.image.pageWidth, huge.image.pageWidth)
  assert.equal(sourceRegion.image.pageHeight, huge.image.pageHeight)
  assert.equal(sourceRegion.image.width, huge.image.pageWidth, 'region reads the unchanged original at full source width')
  assert.ok(sourceRegion.image.height > 100)
  assert.equal(sourceRegion.image.croppedFromFullPage, true)
  assert.equal(sourceRegion.image.derivedFromNativeFullPage, true)
  assert.equal(sourceRegion.image.browserNative, false)

  const hugeAgain = await call('browser_view', { full_page: true })
  assert.equal(hugeAgain.ok, true)
  assert.equal(hugeAgain.image.snapshot, true)
  assert.equal(hugeAgain.image.selection, 'bounded-fallback')
  assert.equal(hugeAgain.image.width, huge.image.width)
  assert.equal(hugeAgain.image.height, 2048)
  assert.equal(hugeAgain.image.pageWidth, huge.image.pageWidth)
  assert.equal(hugeAgain.image.pageHeight, huge.image.pageHeight)
  assert.equal(hugeAgain.image.fullPage, false)
  assert.equal(hugeAgain.captureFallback.used, true)
  assert.equal(hugeAgain.captureFallback.kind, 'bounded-preview')
  assert.deepEqual(hugeAgain.image.nextSlice, { x: 0, y: 2048, width: huge.image.width, height: Math.min(2048, huge.image.pageHeight - 2048) }, 'the full_page fallback advances the continuation cursor')
  const fallbackAgainImage = latestImage()
  assert.ok(fallbackAgainImage.bytes.subarray(0, 8).equals(pngSignature))
  assert.equal(fallbackAgainImage.bytes.length, hugeAgain.image.bytes)
  assert.match(renderText('browser_view', hugeAgain), /Whole-page attachment fallback: /)
  assert.doesNotMatch(renderText('browser_view', hugeAgain), /delivery copy|downscaled|Full-page screenshot 300x/i)

  const nextTile = await call('browser_view', { continuation: true })
  assert.equal(nextTile.ok, true, nextTile.message)
  assert.equal(nextTile.image.selection, 'continuation')
  assert.equal(nextTile.image.continuation, true)
  assert.equal(nextTile.image.width, huge.image.width)
  const nextTileHeight = Math.min(2048, huge.image.pageHeight - 2048)
  assert.deepEqual(nextTile.image.regionPixels, { x: 0, y: 2048, width: huge.image.width, height: nextTileHeight })
  assert.equal(nextTile.image.height, nextTileHeight)
  assert.equal(latestImage().bytes.length, nextTile.image.bytes)
  log('HUGE original preserved:', `region=${sourceRegion.image.width}x${sourceRegion.image.height}`, `fallback=${hugeAgain.image.width}x${hugeAgain.image.height}`, `next=${nextTile.image.width}x${nextTile.image.height}@y${nextTile.image.regionPixels.y}`)
} catch (error) {
  failed = true
  console.error(error)
} finally {
  fixture.closeAllConnections?.()
  fixture.close()
  try { await disposer?.() } catch (error) { console.error('dispose:', error) }
  await new Promise((resolveWait) => setTimeout(resolveWait, 5200))
  try { rmSync(testHome, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }) } catch { /* temporary test folder */ }
}
if (failed) process.exitCode = 1

function latestImage() {
  const item = savedImages.at(-1)
  assert.ok(item, 'expected a saved image attachment')
  return item
}
