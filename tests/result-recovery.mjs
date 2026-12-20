// Native-host regression checks for slow Firefox pages and result recovery.
// Needs Windows, installed Firefox and network access for the live search.
//
// 1. A page that takes 2.5 seconds to respond must still be captured whole.
// 2. browser_fetch({result:N}) data survives a browser reset: reopening an
//    already visited result uses its resolved address, and opening another
//    saved result falls back to the URL from the latest search.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const hostExecutable = resolve(here, '../plugins/browser-search/native/BrowserSearchHost.exe')
const dataDir = mkdtempSync(join(tmpdir(), 'browser-search-recovery-test-'))
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const server = createServer((request, response) => {
  setTimeout(() => {
    if (response.destroyed || response.writableEnded) return
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><meta charset="utf-8"><title>Slow recovery fixture</title><style>body{font:24px sans-serif;padding:40px}</style><h1>Slow recovery fixture</h1><p>Loaded after a 2.5 second delay.</p>')
  }, 2500)
})
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
const slowUrl = `http://127.0.0.1:${server.address().port}/slow`

const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(ELECTRON_|MOZ_|NODE_OPTIONS$)/i.test(key) || /HEADLESS/i.test(key)) delete env[key]
}
const child = spawn(hostExecutable, ['--data', dataDir], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env })
child.stderr.pipe(process.stderr)
const lines = readline.createInterface({ input: child.stdout })
const waiting = new Map()
let sequence = 0
let readyResolve
let readyReject
const ready = new Promise((resolveReady, rejectReady) => { readyResolve = resolveReady; readyReject = rejectReady })
let exited = false
child.on('error', (error) => { if (readyReject) readyReject(error); for (const pending of waiting.values()) pending.reject(error) })
child.on('exit', (code, signal) => {
  exited = true
  const error = new Error(`Native host exited before answering (${code ?? signal ?? 'unknown'})`)
  if (readyReject) readyReject(error)
  for (const pending of waiting.values()) pending.reject(error)
  waiting.clear()
})
lines.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.ready) { readyResolve(message); return }
  const pending = waiting.get(String(message.id))
  if (!pending) return
  waiting.delete(String(message.id))
  pending.resolve(message)
})

function request(payload, label) {
  const id = String(++sequence)
  const startedAt = Date.now()
  return new Promise((resolveRequest, rejectRequest) => {
    if (exited) { rejectRequest(new Error(`Native host is not running (${label})`)); return }
    waiting.set(id, {
      async resolve(message) {
        const wallMs = Date.now() - startedAt
        if (!message.ok) console.log(`${String(wallMs).padStart(6)} ms ERR ${label}: ${message.error}: ${message.message}`)
        else console.log(`${String(wallMs).padStart(6)} ms OK  ${label}`)
        resolveRequest({ ...message, wallMs })
      },
      reject: rejectRequest,
    })
    child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
  })
}

let failed = false
try {
  const hello = await ready
  assert.equal(hello.version, '0.3.0-alpha.7')

  // Regression: this request used to fail inside the old 4.95-second budget
  // while Firefox was waiting for the delayed document and its preview.
  const slow = await request({ op: 'fetch', url: slowUrl, browser: 'firefox' }, 'Firefox slow page capture')
  assert.equal(slow.ok, true, `slow page must be captured, got: ${slow.message}`)
  assert.equal(slow.kind, 'fetch')
  assert.equal(slow.session.browser, 'firefox')
  assert.equal(slow.session.title, 'Slow recovery fixture — Mozilla Firefox')
  assert.equal(slow.image.fullPage, true)
  assert.equal(slow.image.selection, 'auto-full')
  assert.equal(slow.image.format, 'PNG')
  assert.equal(slow.image.mediaType, 'image/png')
  assert.ok(slow.image.width >= 1400 && slow.image.width <= 1500, `unexpected native width ${slow.image.width}`)
  assert.ok(slow.image.height > 300 && slow.image.height <= 2048, `unexpected native height ${slow.image.height}`)
  assert.ok(slow.wallMs >= 2500, 'the delayed page must actually have been awaited')
  assert.ok(slow.wallMs < 30000, `slow page took ${slow.wallMs}ms; expected a single completed capture without a long preview stall`)
  assert.equal(existsSync(slow.image.path), true, 'host must keep the captured original for the session')
  assert.ok(readFileSync(slow.image.path).subarray(0, 8).equals(pngSignature), 'saved capture must be a real PNG')
  console.log('SLOW FIREFOX PAGE OK', `${slow.image.width}x${slow.image.height}`, `wall_ms=${slow.wallMs}`)

  const search = await request({ op: 'search', query: 'web browser standards', browser: 'firefox' }, 'Firefox live search')
  assert.equal(search.ok, true, `search failed: ${search.message}`)
  assert.equal(search.session.browser, 'firefox')
  assert.ok(search.results.length >= 3, `expected at least three live results, got ${search.results.length}`)
  assert.ok(search.results.every((row, index) => row.result === index + 1 && /^https:\/\//.test(row.url)), 'host must cache the numbered result URLs')
  console.log('SEARCH SAVED', `${search.results.length} results, first=${JSON.stringify(search.results[0].title)}`)

  // Open a result normally while the live Google page is still active.
  const first = await request({ op: 'fetch', result: 1, browser: 'firefox' }, 'Open result #1')
  assert.equal(first.ok, true, `opening result #1 failed: ${first.message}`)
  assert.equal(first.session.browser, 'firefox')
  assert.doesNotMatch(first.session.title, /Google (?:—|-|–)/, 'result #1 must open its destination')
  assert.ok(first.image.width >= 1200 && first.image.width <= 1500)
  assert.ok(first.image.height > 300)

  // Simulate the browser instance going away (as CaptureNativeFullPage does
  // after a failed preview). The result cache must survive this reset.
  const closed = await request({ op: 'close' }, 'Reset browser after opened result')
  assert.equal(closed.ok, true)

  const reopened = await request({ op: 'fetch', result: 1, browser: 'firefox' }, 'Reopen result #1 after reset')
  assert.equal(reopened.ok, true, `reopening result #1 failed: ${reopened.message}`)
  assert.equal(reopened.session.browser, 'firefox')
  assert.doesNotMatch(reopened.session.title, /Google (?:—|-|–)/, 'cached result must open its destination in a fresh browser')
  assert.equal(reopened.session.title, first.session.title, 'the resolved destination should be reused after a reset')
  assert.ok(reopened.image.width >= 1200 && reopened.image.height > 300)
  console.log('REOPEN RESULT #1 AFTER RESET OK', JSON.stringify(reopened.session.title))

  // A result that was never visited only has its URL from the latest search.
  // It must still open after the browser was reset again.
  const closedAgain = await request({ op: 'close' }, 'Reset browser before unopened result')
  assert.equal(closedAgain.ok, true)
  const second = await request({ op: 'fetch', result: 2, browser: 'firefox' }, 'Open unvisited result #2 after reset')
  assert.equal(second.ok, true, `opening cached result #2 failed: ${second.message}`)
  assert.equal(second.session.browser, 'firefox')
  assert.doesNotMatch(second.session.title, /Google (?:—|-|–)/, 'cached result URL must leave the search page')
  assert.ok(second.image.width >= 1200 && second.image.height > 300)
  console.log('OPEN UNVISITED RESULT #2 AFTER RESET OK', JSON.stringify(second.session.title))
} catch (error) {
  failed = true
  console.error(error)
} finally {
  try { if (!exited) await request({ op: 'quit' }, 'Quit native host') } catch { /* host already gone */ }
  try { child.stdin.end() } catch { /* already closed */ }
  if (!exited) await Promise.race([new Promise((resolveExit) => child.once('exit', resolveExit)), new Promise((resolveTimeout) => setTimeout(resolveTimeout, 4000))])
  if (!exited) { try { child.kill() } catch { /* already gone */ } }
  server.closeAllConnections?.()
  server.close()
  // Give the private browser a moment to release files in the temporary folder.
  await new Promise((resolveWait) => setTimeout(resolveWait, 3000))
  try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* OS still releasing browser locks; the next run uses a fresh temp folder */ }
}
if (failed) process.exitCode = 1
