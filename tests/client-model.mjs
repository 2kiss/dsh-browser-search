// Fast client checks. Loads the real client factory with a stubbed module loader
// and tests parsing, summaries, captions, formatting, registration and the
// message tables without launching a browser or rendering a GUI.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'

const file = resolve('plugins/browser-search/client.js')
let source = readFileSync(file, 'utf8')
const marker = "    return {\n      inject: ['slots', 'locale'],"
assert.ok(source.includes(marker), 'client factory return marker is missing')
source = source.replace(marker, '    globalThis.__browserSearchInternals = { parseResult, readArgs, summaryFor, captionModel, fitFor, titleFor, firstErrorMessage, messages }\n' + marker)

let definition = null
globalThis.window = { __ModuleLoader__: { load(value) { definition = value } } }
try {
  vm.runInThisContext(source, { filename: file })
} finally {
  delete globalThis.window
}
assert.ok(definition && typeof definition.factory === 'function', 'client must register a factory')
assert.equal(definition.id, '@local/dsh-browser-search')
const factory = definition.factory
assert.equal(typeof factory(() => ({})).apply, 'function')
const internals = globalThis.__browserSearchInternals
delete globalThis.__browserSearchInternals

// Registration: one scoped stylesheet, five tool keys, a private locale namespace and disposers for every resource.
const registered = []
const disposers = []
let registeredLocale = null
let disposed = 0
let stylesheet = null
let removedStylesheet = false
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'style')
    stylesheet = { attributes: {}, textContent: '', setAttribute(name, value) { this.attributes[name] = value }, remove() { removedStylesheet = true } }
    return stylesheet
  },
  head: { appendChild(node) { assert.equal(node, stylesheet) } },
}
const ctx = {
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
  locale: { register(namespace, table) { registeredLocale = { namespace, table }; return () => { disposed += 1 } } },
  slots: {
    inject(name, fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
    register(options) { registered.push(options); return () => { disposed += 1 } },
  },
}
try {
  factory(() => ({})).apply(ctx)
} finally {
  delete globalThis.document
}
assert.equal(stylesheet.textContent.includes('.bsr-lb-root'), true, 'the plugin stylesheet includes the portaled viewer and the embedded stylesheet does not')
assert.equal('data-bsr-styles' in stylesheet.attributes, true)
assert.equal(stylesheet.textContent.includes('font-family:inherit'), true)
assert.equal(registered.filter((item) => item && item.name === 'tool.call.toolview').length, 5)
assert.equal(registeredLocale.namespace, 'browserSearch')
assert.deepEqual(registered.filter((item) => item && item.name === 'tool.call.toolview').map((item) => item.key), ['browser_search', 'browser_fetch', 'browser_view', 'browser_find', 'browser_tabs'])
assert.ok(registered.filter((item) => item && item.name === 'tool.call.toolview').every((item) => item.locale === 'browserSearch'))
for (const dispose of disposers) dispose()
assert.ok(disposed >= 5, 'locale and slot registrations must expose disposers')
assert.equal(removedStylesheet, true, 'disposing the plugin removes its stylesheet')

const { messages } = internals
assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.ru).sort(), 'English and Russian messages must have identical keys')
for (const key of Object.keys(messages.en)) {
  assert.ok(messages.en[key].trim().length > 0, 'empty English message: ' + key)
  assert.ok(messages.ru[key].trim().length > 0, 'empty Russian message: ' + key)
  const varsEn = [...messages.en[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
  const varsRu = [...messages.ru[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
  assert.deepEqual(varsRu, varsEn, 'placeholder mismatch: ' + key)
  assert.equal(/\{\{|\}\}/.test(messages.en[key] + messages.ru[key]), false, 'DSH placeholders use single braces: ' + key)
}

// DSH's translator interpolates {name} with the vars object passed to t().
function translator(language) {
  const table = messages[language]
  return (key, vars) => {
    let value = table[key] ?? key
    if (vars) value = value.replace(/\{(\w+)\}/g, (_, name) => vars[name] !== undefined ? String(vars[name]) : '')
    return value
  }
}
const en = translator('en')
const ru = translator('ru')

function result(lines, attachments = []) {
  return { kind: 'tool-result', phase: 'result', content: [{ type: 'text', text: lines.join('\n') }, ...attachments.map((attachment) => ({ type: 'image', attachment }))], isError: false, meta: {} }
}
function image(width, height, id = 'att_1', mediaType = 'image/png') { return { attachmentId: id, width, height, mediaType } }

// Tall Google results: first bounded Firefox snapshot.
let block = result([
  "Browser snapshot (not the full page): aaii index it's - Google Search",
  "Browser: firefox at 130% default scale. Bounded snapshot, not the full page: PNG 1445x2048 px cropped at 1:1 from the top-left of the saved full-page image. Pixels shown: x=0..1444, y=0..2047. The saved page is 1445x2934 px, over the 2048 px limit in height. Source: Firefox's built-in Screenshot command (Save full page).",
  'Results from the browser accessibility tree (Google redirect URLs are hidden). Open one with browser_fetch({result:N}):',
  '[1] Alpha result', '[2] Beta result',
  'Next unseen part: browser_view({continuation: true}) returns pixels x=0..1444, y=2048..2933 (1445x886 px) from the same saved page.',
], [image(1445, 2048)])
let info = internals.parseResult(block)
assert.equal(info.kind, 'snapshot'); assert.equal(info.snapshot, true); assert.equal(info.continuation, false); assert.equal(info.final, false)
assert.equal(info.browser, 'firefox'); assert.equal(info.results, 2); assert.equal(info.format, 'PNG')
assert.equal(info.pageWidth, 1445); assert.equal(info.pageHeight, 2934)
assert.deepEqual(info.shown, { x1: 0, x2: 1444, y1: 0, y2: 2047 })
assert.equal(internals.summaryFor('browser_search', { query: "aaii index it's" }, info, en), "aaii index it's")
let caption = internals.captionModel(info, image(1445, 2048), en)
assert.deepEqual(caption.facts, ['Firefox', '1445 × 2048 px', 'PNG', 'Results: 2'])
assert.equal(caption.facts.includes('Results: {2}'), false, 'caption placeholders must be interpolated, not printed')
assert.deepEqual(caption.badge, { tone: 'warn', text: 'Not the full page' })
assert.equal(caption.detail, 'Shows y=0–2047 of 2934 px.')
caption = internals.captionModel(info, image(1445, 2048), ru)
assert.deepEqual(caption.facts, ['Firefox', '1445 × 2048 px', 'PNG', 'Результатов: 2'])
assert.equal(caption.badge.text, 'Не вся страница')
assert.equal(caption.detail, 'Показано y=0–2047 из 2934 px.')
assert.deepEqual(internals.fitFor(1445, 2048), { width: 169, height: 240, objectPosition: 'center' })

// Final continuation tile.
block = result([
  "Browser snapshot continuation (not the full page): aaii index it's - Google Search",
  'Browser: firefox at 130% default scale. Next unseen tile, not the full page: PNG 1445x886 px read at 1:1 from the saved full-page image. Pixels shown: x=0..1444, y=2048..2933. The saved page is 1445x2934 px, over the 2048 px limit in height. Earlier tiles are not repeated. Source: Firefox\'s built-in Screenshot command (Save full page).',
  'End of saved page: this was the final unseen tile. All 1445x2934 px of the saved page have now been returned across the tiles.',
], [image(1445, 886)])
info = internals.parseResult(block)
assert.equal(info.snapshot, true); assert.equal(info.continuation, true); assert.equal(info.final, true); assert.equal(info.format, 'PNG')
assert.equal(internals.summaryFor('browser_view', { continuation: true }, info, en), 'Final unseen tile')
assert.equal(internals.summaryFor('browser_view', { continuation: true }, info, ru), 'Последний фрагмент')
caption = internals.captionModel(info, image(1445, 886), en)
assert.deepEqual(caption.badge, { tone: 'warn', text: 'Final unseen tile · not the full page' })
assert.equal(caption.detail, 'Shows y=2048–2933 of 2934 px.')
assert.deepEqual(internals.fitFor(1445, 886), { width: 240, height: 147, objectPosition: 'center' })

// A continuation requested after every part was shown repeats the top preview;
// it is not another unseen tile, so the row and warning must not promise one.
block = result([
  "Browser snapshot continuation (not the full page): aaii index it's - Google Search",
  'Browser: firefox at 130% default scale. Next unseen tile, not the full page: PNG 1445x2048 px read at 1:1 from the saved full-page image. Pixels shown: x=0..1444, y=0..2047. The saved page is 1445x2934 px, over the 2048 px limit in height. Earlier tiles are not repeated. Source: Firefox\'s built-in Screenshot command (Save full page).',
  'No unseen continuation remains: all 1445x2934 px of the saved page were already returned in this session. This call only repeats the bounded top preview.',
], [image(1445, 2048)])
info = internals.parseResult(block)
assert.equal(info.continuation, true); assert.equal(info.allReturned, true); assert.equal(info.final, false)
assert.equal(internals.summaryFor('browser_view', { continuation: true }, info, en), 'Repeated top preview')
assert.equal(internals.summaryFor('browser_view', { continuation: true }, info, ru), 'Повтор верхнего фрагмента')
assert.equal(internals.summaryFor('browser_view', null, { ...info, snapshot: true }, en), 'Repeated top preview')
caption = internals.captionModel(info, image(1445, 2048), en)
assert.deepEqual(caption.badge, { tone: 'warn', text: 'Not the full page' })
assert.equal(caption.detail, 'Shows y=0–2047 of 2934 px. The other parts were already shown.')

// Wide page: the continuation returns only the right-hand tile.
block = result([
  'Browser snapshot continuation (not the full page): Wide policy fixture — Mozilla Firefox',
  'Browser: firefox at 130% default scale. Next unseen tile, not the full page: PNG 1865x1173 px read at 1:1 from the saved full-page image. Pixels shown: x=2048..3912, y=0..1172. The saved page is 3913x1173 px, over the 2048 px limit in width. Earlier tiles are not repeated.',
  'End of saved page: this was the final unseen tile. All 3913x1173 px of the saved page have now been returned across the tiles.',
], [image(1865, 1173)])
info = internals.parseResult(block)
caption = internals.captionModel(info, image(1865, 1173), en)
assert.equal(caption.detail, 'Shows x=2048–3912 of 3913 px.')
assert.equal(caption.badge.text, 'Final unseen tile · not the full page')
assert.equal(info.pageHeight, 1173)

// Whole page that fits within the automatic limit.
block = result([
  'Browser page screenshot: Example Domain',
  "Browser: firefox at 130% default scale. Full-page screenshot 1445x976 px, rendered and saved by Firefox's built-in Screenshot command (Save full page). Page content only, no browser tabs or toolbars. Saved format: PNG. The saved page fits within 2048 px in both width and height, so the whole native image is returned by default.",
], [image(1445, 976)])
info = internals.parseResult(block)
assert.equal(info.kind, 'fetch'); assert.equal(info.fullPage, true); assert.equal(info.snapshot, false); assert.equal(info.viewport, false); assert.equal(info.format, 'PNG')
assert.equal(internals.summaryFor('browser_fetch', { url: 'https://example.com' }, info, en), 'https://example.com')
assert.equal(internals.summaryFor('browser_fetch', { result: 3 }, info, en), 'Result 3')
assert.equal(internals.summaryFor('browser_fetch', { result: 3 }, info, ru), 'Результат 3')
assert.equal(internals.summaryFor('browser_fetch', null, info, en), 'Example Domain', 'lost call head falls back to page title')
caption = internals.captionModel(info, image(1445, 976), en)
assert.deepEqual(caption.badge, { tone: 'info', text: 'Whole page' })
assert.equal(caption.detail, '')
assert.deepEqual(internals.fitFor(1445, 976), { width: 240, height: 162, objectPosition: 'center' })

// Explicit whole-page capture from Edge as a native JPEG.
block = result([
  'Browser search: Web browser - Wikipedia',
  "Browser: edge at 130% default scale. Full-page screenshot 1277x7153 px, rendered and saved by Microsoft Edge's built-in Web capture (Capture full page). Page content only, no browser tabs or toolbars. Saved format: JPEG. Returned whole because full_page: true was requested. This is not a snapshot; tall images may be scaled down for display.",
], [image(1277, 7153, 'att_edge', 'image/jpeg')])
info = internals.parseResult(block)
assert.equal(info.kind, 'search'); assert.equal(info.fullPage, true); assert.equal(info.explicitFull, true); assert.equal(info.format, 'JPEG'); assert.equal(info.browser, 'edge')
caption = internals.captionModel(info, image(1277, 7153, 'att_edge', 'image/jpeg'), en)
assert.deepEqual(caption.facts, ['Edge', '1277 × 7153 px', 'JPEG'])
assert.deepEqual(internals.fitFor(1277, 7153), { width: 60, height: 240, objectPosition: 'center top' })
assert.equal(internals.summaryFor('browser_view', { full_page: true }, info, en), 'Whole saved page')
assert.equal(internals.summaryFor('browser_view', { full_page: true }, info, ru), 'Вся сохранённая страница')

// Region crop with enlargement.
block = result([
  'Browser full-page screenshot region: Web browser - Wikipedia',
  "Browser: firefox at 130% default scale. Region of the saved full-page screenshot: PNG 1387x704 px from a 1445x2934 px page, zoom 2x. Source pixels: x=0, y=0, width=1387, height=704. Cropped from the saved original; no new capture.",
], [image(1387, 704)])
info = internals.parseResult(block)
assert.equal(info.region, true); assert.equal(info.snapshot, false); assert.equal(info.fullPage, false)
assert.deepEqual(info.regionInfo, { pageWidth: 1445, pageHeight: 2934, zoom: 2, format: 'PNG' })
const regionArgs = { region: { x_percent: 0, y_percent: 0, width_percent: 40, height_percent: 40 }, zoom: 2 }
assert.equal(internals.summaryFor('browser_view', regionArgs, info, en), 'Region 40% × 40% · Zoom 2×')
assert.equal(internals.summaryFor('browser_view', regionArgs, info, ru), 'Область 40% × 40% · Масштаб 2×')
caption = internals.captionModel(info, image(1387, 704), en)
assert.deepEqual(caption.badge, { tone: 'info', text: 'Region of the saved page' })
assert.equal(caption.detail, 'Page 1445 × 2934 px · zoom 2×')
assert.equal(internals.captionModel(info, image(1387, 704), ru).detail, 'Страница 1445 × 2934 px · масштаб 2×')

// Live viewport including the browser window frame.
block = result([
  'Browser viewport screenshot: Example Domain',
  'Browser: firefox at 130% default scale. Viewport screenshot 1445x807 px, including the browser window frame.',
], [image(1445, 807)])
info = internals.parseResult(block)
assert.equal(info.viewport, true); assert.equal(info.frame, true); assert.equal(info.fullPage, false)
assert.equal(internals.summaryFor('browser_view', { scroll: 'down', pages: 2 }, info, en), 'Scroll down')
assert.equal(internals.summaryFor('browser_view', { scroll: 'top' }, info, ru), 'К началу страницы')
assert.equal(internals.summaryFor('browser_view', {}, info, en), 'Live viewport')
caption = internals.captionModel(info, image(1445, 807), en)
assert.deepEqual(caption.badge, { tone: 'neutral', text: 'Live viewport' })
assert.equal(caption.detail, 'Includes the browser window frame.')

// Find on the live page.
block = result([
  'Browser find in page: Example Domain',
  'Browser: firefox at 130% default scale. Viewport screenshot 1445x807 px, including the browser window frame.',
  'Find "Example", occurrence 1 of 3 accessible matches: scrolled into view and outlined in amber on the screenshot.',
], [image(1445, 807)])
info = internals.parseResult(block)
assert.deepEqual(info.match, { text: 'Example', occurrence: 1, total: 3, highlighted: true, note: 'scrolled into view and outlined in amber on the screenshot.' })
assert.equal(internals.summaryFor('browser_find', { text: 'Example' }, info, en), 'Example')
caption = internals.captionModel(info, image(1445, 807), en)
assert.deepEqual(caption.badge, { tone: 'info', text: 'Live page' })
assert.equal(caption.detail, 'Occurrence 1 of 3 · outlined on the live page.')
caption = internals.captionModel(info, image(1445, 807), ru)
assert.equal(caption.badge.text, 'Текущая страница')
assert.equal(caption.detail, 'Совпадение 1 из 3 · выделено на текущей странице.')
const plain = result(['Browser find in page: Example Domain', 'Browser: edge at 130% default scale. Viewport screenshot 1445x807 px.', 'Find "missing", occurrence 2 of 5 accessible matches: no visible outline was drawn.'], [image(1445, 807)])
info = internals.parseResult(plain)
assert.equal(info.match.highlighted, false)
assert.equal(internals.captionModel(info, image(1445, 807), en).detail, 'Occurrence 2 of 5 · no visible outline was drawn.')
assert.equal(internals.captionModel(info, image(1445, 807), ru).detail, 'Совпадение 2 из 5 · обводка не отображается.')

// Recorded sessions from earlier releases use the old wording; it must still parse.
block = result([
  "Real-browser web search: aaii index it's - Google Search",
  "Browser: firefox at 130% default scale. Bounded snapshot, NOT the full page: PNG 1445x2048px cropped at 1:1 pixels from the top-left of the browser-native saved full-page raster. Shown pixels: x=0..1444, y=0..2047. The saved page is 1445x2934px, which exceeds the 2048px limit in height.",
], [image(1445, 2048)])
info = internals.parseResult(block)
assert.equal(info.kind, 'search'); assert.equal(info.snapshot, true); assert.equal(info.format, 'PNG')
assert.equal(info.pageHeight, 2934); assert.deepEqual(info.shown, { x1: 0, x2: 1444, y1: 0, y2: 2047 })
assert.equal(internals.captionModel(info, image(1445, 2048), en).detail, 'Shows y=0–2047 of 2934 px.')
block = result([
  'Real-browser in-page find: Example Domain',
  'Browser: firefox at 130% default scale. Viewport screenshot 1445x807px including the browser window frame.',
  'Find "Example", occurrence 1 of 3 accessible match(es): scrolled into view and outlined in amber on the screenshot.',
], [image(1445, 807)])
info = internals.parseResult(block)
assert.equal(info.kind, 'find'); assert.equal(info.viewport, true); assert.equal(info.frame, true); assert.equal(info.match.highlighted, true)
assert.equal(internals.captionModel(info, image(1445, 807), ru).detail, 'Совпадение 1 из 3 · выделено на текущей странице.')
block = result([
  'Real-browser page: Example Domain',
  "Browser: firefox at 130% default scale. Full-page screenshot 1445x976px, rendered and saved by Firefox's built-in Screenshot command (Save full page). Saved format: PNG. The saved page fits within the 2048px automatic limit in both width and height, so the whole native image is returned by default.",
], [image(1445, 976)])
info = internals.parseResult(block)
assert.equal(info.kind, 'fetch'); assert.equal(info.fullPage, true)
assert.equal(internals.captionModel(info, image(1445, 976), en).badge.text, 'Whole page')
block = result([
  'Browser full-page screenshot region: Web browser - Wikipedia',
  "Browser: firefox at 130% default scale. Region from the browser's saved full-page screenshot: output PNG 1387x704px from a 1445x2934px page, zoom 2x. Pixel box on the saved page: x=0, y=0, width=1387, height=704.",
], [image(1387, 704)])
info = internals.parseResult(block)
assert.equal(info.region, true); assert.deepEqual(info.regionInfo, { pageWidth: 1445, pageHeight: 2934, zoom: 2, format: 'PNG' })
assert.equal(internals.captionModel(info, image(1387, 704), en).detail, 'Page 1445 × 2934 px · zoom 2×')

// Errors, row summaries and argument parsing.
block = { kind: 'tool-result', phase: 'result', content: [{ type: 'text', text: 'Error: No installed Firefox or Microsoft Edge was found\nDetails: checked registry' }], isError: true, error: { name: 'ToolError', code: 'NO_BROWSER' }, meta: {} }
info = internals.parseResult(block)
assert.equal(internals.firstErrorMessage(info.text, en), 'No installed Firefox or Microsoft Edge was found')
assert.equal(internals.firstErrorMessage('', en), 'Browser Search call failed')
assert.equal(internals.firstErrorMessage('Error: BOOM', ru), 'BOOM')
assert.deepEqual(internals.readArgs({ phase: 'start', argsRaw: '{"url":"https://example.com"}' }), { url: 'https://example.com' })
assert.equal(internals.readArgs({ phase: 'preparing' }), null)
assert.equal(internals.readArgs({ phase: 'start', argsRaw: '{broken' }), null)
assert.deepEqual(internals.readArgs({ call: { argsRaw: '{"query":"cats"}' } }), { query: 'cats' })
assert.equal(internals.readArgs({ call: null }), null)
assert.equal(internals.titleFor('browser_search', en), 'Web search')
assert.equal(internals.titleFor('browser_fetch', ru), 'Открыть страницу')
assert.equal(internals.titleFor('browser_view', en), 'Page screenshot')
assert.equal(internals.titleFor('browser_find', ru), 'Поиск на странице')
assert.equal(internals.titleFor('browser_tabs', en), 'Browser tabs')
assert.equal(internals.titleFor('browser_tabs', ru), 'Вкладки браузера')
assert.equal(internals.summaryFor('browser_tabs', { action: 'list' }, null, en), 'List tabs')
assert.equal(internals.summaryFor('browser_tabs', { action: 'select', tab: 'page-1' }, null, ru), 'Выбрать вкладку page-1')
assert.equal(internals.summaryFor('browser_tabs', { action: 'close', tab: 'page-2' }, null, en), 'Close tab page-2')

// Preview geometry: no upscaling, extreme aspect ratios clamped, useful edges kept visible.
assert.deepEqual(internals.fitFor(200, 100), { width: 200, height: 100, objectPosition: 'center' })
assert.deepEqual(internals.fitFor(4000, 500), { width: 240, height: 60, objectPosition: 'left center' })
assert.deepEqual(internals.fitFor(1277, 7153), { width: 60, height: 240, objectPosition: 'center top' })
assert.deepEqual(internals.fitFor(undefined, undefined), { width: 240, height: 150, objectPosition: 'center' })
assert.equal(internals.parseResult(null).images.length, 0)
console.log('client-model: locales, registration, parsing (current and legacy wording), summaries, captions and geometry passed')
