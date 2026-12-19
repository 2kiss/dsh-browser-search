// Integration test with a mock DSH UI answerer. Uses its own temporary DSH_HOME
// and never writes the real user's consent file. Requires Windows, an installed
// Firefox and network access for the live Google page.
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const testHome = mkdtempSync(join(tmpdir(), 'browser-search-consent-test-'))
process.env.DSH_HOME = testHome
const { apply } = await import(pathToFileURL(resolve('plugins/browser-search/index.js')).href)

const tools = new Map()
let disposer
let askCalls = 0
let answerLabel = 'Разрешить'
let prompt
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  attachments: {
    async saveImage({ data, mediaType, name }) {
      return { attachmentId: 'att_test', mediaType, bytes: data.byteLength, width: 1461, height: 911, name }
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
assert.match(ctx.guide.text, /browser_find/)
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
const before = await doctor()
assert.equal(before.version, '0.3.0-alpha.3')
assert.equal(before.consent.required, true)
assert.equal(before.consent.granted, false)
assert.equal(before.running, null)
assert.equal(askCalls, 0, 'doctor must not request consent or launch a browser')
console.log('DOCTOR', before.version, 'installed=', Object.entries(before.browsers).filter(([, value]) => value.installed).map(([key]) => key).join('+'), 'consent_granted=', before.consent.granted)

const search = await tools.get('browser_search').execute({ query: "aaii index it's", browser: 'firefox' }, exec)
assert.equal(askCalls, 1, 'consent must be asked exactly once before launch')
assert.equal(prompt.questions[0].id, 'browser-search-consent-v1')
assert.ok(prompt.questions[0].options.some((o) => o.label === 'Разрешить'))
const consentFile = join(testHome, 'browser-search', 'consent.json')
assert.ok(existsSync(consentFile), 'positive answer must be persisted')
assert.equal(JSON.parse(readFileSync(consentFile, 'utf8')).granted, true)
assert.equal(search.ok, true)
assert.equal(search.pageScaleFactor, 1.3)
assert.equal(search.image.fullPage, undefined)
assert.ok(search.image.width >= 1400 && search.image.width <= 1500, '130% viewport capture stays near 1440px wide')
assert.ok(search.image.height >= 850 && search.image.height <= 950)
assert.ok(search.results.length >= 5)
const blocks = tools.get('browser_search').output.render({}, search)
assert.equal(blocks[0].type, 'image')
assert.equal(blocks[1].type, 'text')
assert.match(blocks[1].text, /130% default scale/)
console.log('SEARCH', search.session.title, `${search.image.width}x${search.image.height}`, 'results=', search.results.length, 'consent_calls=', askCalls, 'ms=', Date.now() - started)

const after = await doctor()
assert.equal(after.consent.granted, true)
assert.equal(after.running.browser, 'firefox')
const view = await tools.get('browser_view').execute({ scroll: 'down', pages: 1 }, exec)
assert.equal(view.kind, 'view')
assert.equal(view.pageScaleFactor, 1.3)
assert.ok(view.image.height >= 850 && view.image.width >= 1400)
console.log('VIEW', view.session.title, `${view.image.width}x${view.image.height}`, 'scope=', view.image.captureScope)

const find = await tools.get('browser_find').execute({ text: 'Bullish', occurrence: 1 }, exec)
assert.equal(askCalls, 1, 'stored consent must not prompt again')
assert.equal(find.kind, 'find')
assert.equal(find.match.highlighted, true)
assert.equal(find.match.visible, true)
assert.equal(find.image.highlighted, true)
const findBlocks = tools.get('browser_find').output.render({}, find)
assert.equal(findBlocks[0].type, 'image')
assert.match(findBlocks[1].text, /outlined in amber/)
console.log('FIND', JSON.stringify(find.match).slice(0, 270), 'image_highlighted=', find.image.highlighted)

// Revocation: deleting the file makes the next call ask again. Here the mock user declines.
rmSync(consentFile)
answerLabel = 'Отклонить'
await assert.rejects(
  () => tools.get('browser_view').execute({}, exec),
  /did not grant Browser Search consent.*No browser was launched/s,
)
assert.equal(askCalls, 2)
assert.equal(existsSync(consentFile), false, 'denial must not persist consent')
console.log('DENIAL', 'ask_calls=', askCalls, 'consent_file_exists=', existsSync(consentFile))

await disposer()
await new Promise((r) => setTimeout(r, 5500))
rmSync(testHome, { recursive: true, force: true })
console.log('DISPOSED')
