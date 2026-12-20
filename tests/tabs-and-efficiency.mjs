// Deterministic native-host checks for logical tabs, hibernation and memory
// accounting. Needs Windows and installed Firefox; network is not required
// because every page is served from a local HTTP fixture.
//
//   node tests/tabs-and-efficiency.mjs
//
// The test uses a temporary data folder and short timeouts supplied through
// the documented environment variables. It never touches user browser profiles.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import readline from 'node:readline'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const hostExecutable = resolve(here, '../plugins/browser-search/native/BrowserSearchHost.exe')
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const sleep = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

const pages = {
  '/alpha': {
    title: 'Alpha tall fixture',
    body: '<style>html,body{margin:0;min-height:2850px;color:#111;font:26px sans-serif}body{background:linear-gradient(#fde68a 0 2048px,#0e7490 2048px)}h1{margin:40px}</style><h1>Alpha tall fixture heading alpha-marker</h1><p>The first logical tab is taller than 2048 physical pixels.</p>',
  },
  '/beta': {
    title: 'Beta fixture',
    body: '<style>body{font:26px sans-serif;padding:40px}</style><h1>Beta fixture heading</h1><p>Second logical tab, beta-marker.</p>',
  },
  '/gamma': {
    title: 'Gamma fixture',
    body: '<style>body{font:26px sans-serif;padding:40px}</style><h1>Gamma fixture heading</h1><p>Third logical tab, gamma-marker.</p>',
  },
  '/delta': {
    title: 'Delta fixture',
    body: '<style>body{font:26px sans-serif;padding:40px}</style><h1>Delta fixture heading</h1><p>Fourth logical tab, delta-marker.</p>',
  },
}
const server = createServer((request, response) => {
  const page = pages[new URL(request.url, 'http://127.0.0.1').pathname] || pages['/beta']
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><meta charset="utf-8"><title>${page.title}</title>${page.body}`)
})
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
const baseUrl = `http://127.0.0.1:${server.address().port}`

function browserProcessTable() {
  const script = "$rows = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'firefox.exe' -or $_.Name -eq 'msedge.exe' } | ForEach-Object { @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId } }); ConvertTo-Json -Compress -InputObject $rows"
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim() || '[]')
}
const baselineProcesses = browserProcessTable()
const baselineBrowserPids = new Set(baselineProcesses.map((entry) => entry.pid))
async function assertNoPrivateBrowserProcesses(label) {
  // HibernateBrowser waits until the root process exits. Give the OS a short
  // moment to reap the remaining job members, then verify by PID rather than
  // trusting only the host's own accounting.
  let extra = []
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = browserProcessTable()
    const parents = new Map(current.map((entry) => [entry.pid, entry.ppid]))
    // A user's normal Firefox can open a new content process under its
    // pre-existing parent while this test runs. Ignore descendants of any
    // browser process that existed before the test; keep our private tree.
    const stemsFromBaseline = (pid) => {
      for (let depth = 0, cursor = pid; cursor > 0 && depth < 32; depth++) {
        if (baselineBrowserPids.has(cursor)) return true
        cursor = parents.get(cursor) || 0
      }
      return false
    }
    extra = current.map((entry) => entry.pid).filter((pid) => !stemsFromBaseline(pid))
    if (extra.length === 0) break
    await sleep(150)
  }
  assert.deepEqual(extra, [], `${label}: private browser processes still running: ${extra.join(', ')}`)
}

async function withHost(environment, body) {
  const dataDir = mkdtempSync(join(tmpdir(), 'browser-search-tabs-test-'))
  const env = { ...process.env, DSH_BROWSER_SEARCH_DEBUG_TIMING: '0', ...environment }
  const child = spawn(hostExecutable, ['--data', dataDir], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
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
    const error = new Error(`Native host exited before answering (${code ?? signal ?? 'unknown'}): ${stderr.trim().split(/\r?\n/).slice(-2).join(' ')}`)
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
    pending(message)
  })
  function request(payload) {
    const id = String(++sequence)
    return new Promise((resolveRequest, rejectRequest) => {
      if (exited) { rejectRequest(new Error('Native host is not running')); return }
      waiting.set(id, resolveRequest)
      child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
    })
  }
  async function timed(payload) {
    const startedAt = performance.now()
    const result = await request(payload)
    return { ...result, wallMs: Math.round(performance.now() - startedAt) }
  }
  async function waitForHibernate(timeoutMs = 7000) {
    const deadline = Date.now() + timeoutMs
    let ping
    do {
      ping = await timed({ op: 'ping' })
      if (!ping.ok) throw new Error(`ping failed: ${ping.message}`)
      if (ping.resources.liveBrowser === false) return ping
      await sleep(120)
    } while (Date.now() < deadline)
    throw new Error(`browser did not hibernate within ${timeoutMs} ms: ${JSON.stringify(ping.resources)}`)
  }
  try {
    const hello = await ready
    assert.equal(hello.version, '0.3.0-alpha.7')
    await body({ request, timed, waitForHibernate, hello, dataDir })
  } finally {
    try { if (!exited) await request({ op: 'quit' }) } catch { /* host already closed */ }
    try { child.stdin.end() } catch { /* already closed */ }
    if (!exited) await Promise.race([new Promise((resolveExit) => child.once('exit', resolveExit)), sleep(4500)])
    if (!exited) { try { child.kill() } catch { /* already gone */ } }
    try { lines.close() } catch { /* already closed */ }
    await sleep(900)
    try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) } catch { /* browser may release a lock late; temp folder is disposable */ }
  }
}

let failed = false
try {
  // ---------------------------------------------------------------------------
  // Part 1: one live native tab, suspended logical tabs, idle hibernation.
  // ---------------------------------------------------------------------------
  await withHost({
    DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS: '800',
    DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB: '0',
    DSH_BROWSER_SEARCH_MAX_TABS: '3',
  }, async ({ request, timed, waitForHibernate }) => {
    const initial = await timed({ op: 'ping' })
    assert.equal(initial.version, '0.3.0-alpha.7')
    assert.equal(initial.efficiency.tabModel, 'single-live-native-tab-with-suspended-logical-tabs')
    assert.equal(initial.efficiency.idleHibernateMs, 800)
    assert.equal(initial.efficiency.maxTabs, 3)
    assert.equal(initial.efficiency.memoryBudgetBytes, 0)
    assert.equal(initial.resources.liveBrowser, false)
    assert.equal(initial.resources.browserProcesses, 0)
    assert.equal(initial.running, null)
    assert.equal(initial.efficiency.hibernatedSinceLastRequest, false, 'a new host has not hibernated since the last live request')
    console.log('POLICY', JSON.stringify({ idleMs: initial.efficiency.idleHibernateMs, budgetMb: initial.efficiency.memoryBudgetMb, maxTabs: initial.efficiency.maxTabs }))

    const empty = await timed({ op: 'tabs', action: 'list' })
    assert.equal(empty.ok, true)
    assert.equal(empty.kind, 'tabs')
    assert.deepEqual(empty.tabs, [])
    assert.equal(empty.liveNativeTabs, 0)
    assert.equal(empty.resources.liveBrowser, false, 'listing tabs must never launch a browser')

    // First page: tall local fixture, bounded snapshot by default.
    const alpha = await timed({ op: 'fetch', url: `${baseUrl}/alpha`, browser: 'firefox' })
    assert.equal(alpha.ok, true, alpha.message)
    assert.equal(alpha.kind, 'fetch')
    assert.equal(alpha.image.snapshot, true)
    assert.equal(alpha.image.selection, 'auto-snapshot')
    assert.equal(alpha.image.format, 'PNG')
    assert.equal(alpha.image.width, 1445)
    assert.equal(alpha.image.height, 2048)
    assert.ok(alpha.image.pageHeight > 2048, `local alpha fixture must exceed the automatic limit, got ${alpha.image.pageHeight}`)
    assert.equal(alpha.image.nextSlice.y, 2048)
    assert.equal(alpha.tab.id, 'page-1'); assert.equal(alpha.tab.role, 'page'); assert.equal(alpha.tab.state, 'live')
    assert.deepEqual(alpha.tabs.map((tab) => tab.id), ['page-1'])
    assert.equal(alpha.resources.liveNativeTabs, 1)
    assert.equal(alpha.resources.liveBrowser, true)
    assert.ok(alpha.resources.browserProcesses >= 2, 'Firefox should report its whole process tree, not only the parent window process')
    assert.ok(alpha.resources.browserPrivateBytes > 50 * 1024 * 1024, 'private browser memory must be measured')
    assert.ok(alpha.resources.totalPrivateBytes >= alpha.resources.browserPrivateBytes)
    assert.ok(existsSync(alpha.image.path), 'bounded snapshot path must exist when returned')
    const firstPid = alpha.session.pid
    console.log('OPEN ALPHA', `${alpha.image.width}x${alpha.image.height} of ${alpha.image.pageWidth}x${alpha.image.pageHeight}`, `ms=${alpha.wallMs}`, `procs=${alpha.resources.browserProcesses}`, `wsMB=${Math.round(alpha.resources.browserWorkingSetBytes / 1048576)}`, `privMB=${Math.round(alpha.resources.browserPrivateBytes / 1048576)}`)

    // Listing and cropping must not create additional native tabs/processes.
    const listed = await timed({ op: 'tabs', action: 'list' })
    assert.equal(listed.ok, true)
    assert.equal(listed.tabs.length, 1)
    assert.equal(listed.tabs[0].foreground, true)
    assert.equal(listed.tabs[0].nativeRenderer, true)
    assert.equal(listed.resources.liveNativeTabs, 1)
    assert.equal(listed.resources.browserProcesses, alpha.resources.browserProcesses)
    assert.ok(listed.resources.browserWorkingSetBytes > 50 * 1024 * 1024, 'listing tabs must keep the same live browser, not hibernate or relaunch it')
    assert.equal(existsSync(alpha.image.path), false, 'previous derived crop should be removed once the next request is received')
    const regionLive = await timed({ op: 'view', region: { x_percent: 0, y_percent: 0, width_percent: 100, height_percent: 40 } })
    assert.equal(regionLive.ok, true, regionLive.message)
    assert.equal(regionLive.image.selection, 'region')
    assert.equal(regionLive.tab.id, 'page-1')
    assert.equal(regionLive.session.pid, firstPid, 'region read must run on the same browser instance')
    const regionBytes = regionLive.bytes

    // Idle hibernation: wait for the timer, then require the OS to have no
    // private browser processes left. The saved original and logical tab stay.
    const idle = await waitForHibernate()
    assert.equal(idle.resources.liveBrowser, false)
    assert.equal(idle.resources.browserProcesses, 0)
    assert.equal(idle.resources.browserWorkingSetBytes, 0)
    assert.equal(idle.resources.browserPrivateBytes, 0)
    assert.equal(idle.resources.liveNativeTabs, 0)
    assert.equal(idle.efficiency.hibernatedSinceLastRequest, true)
    assert.equal(idle.efficiency.lastHibernate.reason, 'idle-timeout')
    assert.equal(idle.efficiency.lastHibernate.browser, 'firefox')
    assert.equal(idle.efficiency.lastHibernate.releasedProcesses, alpha.resources.browserProcesses)
    assert.ok(idle.efficiency.lastHibernate.releasedWorkingSetBytes > 100 * 1024 * 1024)
    assert.ok(idle.efficiency.lastHibernate.releasedPrivateBytes > 50 * 1024 * 1024)
    assert.ok(idle.efficiency.lastHibernate.logicalTabsKept >= 1)
    await assertNoPrivateBrowserProcesses('after idle hibernation')
    assert.equal(existsSync(alpha.image.path), false)
    console.log('IDLE HIBERNATE', `afterMs≈800`, `releasedProcs=${idle.efficiency.lastHibernate.releasedProcesses}`, `releasedWSMB=${Math.round(idle.efficiency.lastHibernate.releasedWorkingSetBytes / 1048576)}`, `releasedPrivMB=${Math.round(idle.efficiency.lastHibernate.releasedPrivateBytes / 1048576)}`)

    // Read-only views must work from disk after hibernation without waking a browser.
    const regionHibernated = await timed({ op: 'view', region: { x_percent: 0, y_percent: 0, width_percent: 100, height_percent: 40 } })
    assert.equal(regionHibernated.ok, true, regionHibernated.message)
    assert.equal(regionHibernated.session.hibernated, true)
    assert.equal(regionHibernated.session.live, false)
    assert.equal(regionHibernated.session.pid, -1)
    assert.equal(regionHibernated.image.selection, 'region')
    assert.equal(regionHibernated.resources.liveBrowser, false)
    assert.equal(regionHibernated.resources.browserProcesses, 0)
    assert.deepEqual(regionHibernated.results, alpha.results)
    assert.ok(regionHibernated.image.height > 100)
    assert.ok(regionHibernated.wallMs < 700, `read-only region after hibernation took ${regionHibernated.wallMs} ms; it should be served from disk`)
    const continuation = await timed({ op: 'view', continuation: true })
    assert.equal(continuation.ok, true, continuation.message)
    assert.equal(continuation.image.continuation, true)
    assert.equal(continuation.image.selection, 'continuation')
    assert.equal(continuation.image.regionPixels.y, 2048)
    assert.equal(continuation.image.height, alpha.image.pageHeight - 2048)
    assert.equal(continuation.resources.liveBrowser, false, 'continuation must not relaunch the browser')
    assert.ok(continuation.wallMs < 700)
    assert.ok(existsSync(continuation.image.path))
    await assertNoPrivateBrowserProcesses('after read-only views')
    console.log('OFFLINE VIEW region=', `${regionHibernated.wallMs}ms`, 'continuation=', `${continuation.wallMs}ms`, `tile=${continuation.image.width}x${continuation.image.height} y=${continuation.image.regionPixels.y}`)

    // A tab list while hibernated is metadata-only and must not launch a browser.
    const listHibernated = await timed({ op: 'tabs', action: 'list' })
    assert.equal(listHibernated.ok, true)
    assert.equal(listHibernated.tabs[0].id, 'page-1')
    assert.equal(listHibernated.tabs[0].state, 'hibernated')
    assert.equal(listHibernated.liveNativeTabs, 0)
    assert.equal(listHibernated.resources.liveBrowser, false)
    assert.ok(listHibernated.wallMs < 500)
    await assertNoPrivateBrowserProcesses('after listing hibernated tabs')

    // A new navigation wakes one browser and creates a second logical tab;
    // the old page is now suspended, without a renderer of its own.
    const beta = await timed({ op: 'fetch', url: `${baseUrl}/beta`, browser: 'firefox' })
    assert.equal(beta.ok, true, beta.message)
    assert.equal(beta.tab.id, 'page-2'); assert.equal(beta.tab.state, 'live')
    assert.deepEqual(beta.tabs.map((tab) => `${tab.id}:${tab.state}`), ['page-1:suspended', 'page-2:live'])
    assert.ok(beta.tabs[0].nativeRenderer === false && beta.tabs[1].nativeRenderer === true)
    assert.equal(beta.resources.liveNativeTabs, 1)
    // Firefox can keep one extra helper process between cold starts. The
    // logical contract is one live native renderer for the foreground tab,
    // checked above; the suspended tab must not add a second content process.
    assert.ok(beta.resources.browserProcesses <= alpha.resources.browserProcesses + 2, 'suspending a logical tab must not grow the private browser process tree')
    const afterBetaPing = await timed({ op: 'ping' })
    assert.equal(afterBetaPing.resources.liveBrowser, true)
    assert.equal(afterBetaPing.efficiency.hibernatedSinceLastRequest, false, 'a successful live fetch clears the since-last-request hibernation flag')
    console.log('OPEN BETA after hibernation', `ms=${beta.wallMs}`, `tabs=${beta.tabs.map((tab) => tab.id + ':' + tab.state).join(',')}`)

    // Selecting the suspended alpha tab brings it back by URL; beta is suspended.
    const selected = await timed({ op: 'tabs', action: 'select', tab: 'page-1' })
    assert.equal(selected.ok, true, selected.message)
    assert.equal(selected.tabAction, 'selected')
    assert.equal(selected.kind, 'fetch')
    assert.equal(selected.session.browser, 'firefox')
    assert.equal(selected.tab.id, 'page-1'); assert.equal(selected.tab.state, 'live')
    assert.equal(selected.tabs.find((tab) => tab.id === 'page-2').state, 'suspended')
    assert.equal(selected.image.snapshot, true)
    assert.ok(selected.image.pageHeight > 2048)
    assert.equal(selected.resources.liveNativeTabs, 1)
    console.log('SELECT page-1', `ms=${selected.wallMs}`, `title=${JSON.stringify(selected.session.title)}`, `tabs=${selected.tabs.map((tab) => tab.id + ':' + tab.state).join(',')}`)

    // Capacity is bounded. With maxTabs=3, closing/evicting the oldest
    // suspended tab keeps search data and the current page intact.
    const gamma = await timed({ op: 'fetch', url: `${baseUrl}/gamma`, browser: 'firefox' })
    assert.equal(gamma.ok, true, gamma.message)
    assert.deepEqual(gamma.tabs.map((tab) => tab.id), ['page-1', 'page-2', 'page-3'], 'each fetch opens one logical page tab')
    const delta = await timed({ op: 'fetch', url: `${baseUrl}/delta`, browser: 'firefox' })
    assert.equal(delta.ok, true, delta.message)
    assert.equal(delta.tabs.length, 3, 'logical tabs must stay within maxTabs')
    assert.deepEqual(delta.tabs.map((tab) => tab.id), ['page-1', 'page-3', 'page-4'], 'capacity should evict the least recently used suspended tab (page-2)')
    assert.equal(delta.tabs.find((tab) => tab.id === 'page-4').state, 'live')
    assert.equal(delta.tabs.filter((tab) => tab.state === 'live').length, 1)
    assert.equal(delta.resources.liveNativeTabs, 1)
    console.log('LRU BOUND', `max=3 tabs=${delta.tabs.map((tab) => tab.id + ':' + tab.state).join(',')}`)

    // Closing a suspended tab is metadata-only. Closing the foreground tab
    // also releases the private browser and promotes the most recent remaining tab.
    const idleBeforeClose = await waitForHibernate()
    assert.equal(idleBeforeClose.resources.liveBrowser, false)
    const reopened = await timed({ op: 'tabs', action: 'select', tab: 'page-4' })
    assert.equal(reopened.ok, true, reopened.message)
    const pidBeforeClose = reopened.session.pid
    assert.ok(pidBeforeClose > 0)
    const closedSuspended = await timed({ op: 'tabs', action: 'close', tab: 'page-1' })
    assert.equal(closedSuspended.ok, true, closedSuspended.message)
    assert.equal(closedSuspended.action, 'close')
    assert.equal(closedSuspended.closedTab, 'page-1')
    assert.deepEqual(closedSuspended.tabs.map((tab) => tab.id), ['page-3', 'page-4'])
    assert.equal(closedSuspended.resources.liveBrowser, true, 'closing a suspended tab must not disturb the live foreground tab')
    const afterSuspendedClose = await timed({ op: 'ping' })
    assert.equal(afterSuspendedClose.running.pid, pidBeforeClose)
    const closedForeground = await timed({ op: 'tabs', action: 'close', tab: 'page-4' })
    assert.equal(closedForeground.ok, true, closedForeground.message)
    assert.equal(closedForeground.action, 'close')
    assert.equal(closedForeground.closedTab, 'page-4')
    assert.deepEqual(closedForeground.tabs.map((tab) => `${tab.id}:${tab.state}`), ['page-3:hibernated'])
    assert.equal(closedForeground.liveNativeTabs, 0)
    assert.equal(closedForeground.resources.liveBrowser, false)
    assert.equal(closedForeground.resources.browserProcesses, 0)
    const afterClose = await timed({ op: 'ping' })
    assert.equal(afterClose.efficiency.lastHibernate.reason, 'tab-closed')
    assert.equal(afterClose.efficiency.lastHibernate.liveBrowser, false)
    await assertNoPrivateBrowserProcesses('after closing the foreground tab')
    console.log('CLOSE foreground released browser; remaining=', closedForeground.tabs.map((tab) => tab.id + ':' + tab.state).join(','))

    // The remaining hibernated tab still reopens; a missing id is a clean error.
    const bad = await timed({ op: 'tabs', action: 'select', tab: 'page-999' })
    assert.equal(bad.ok, false); assert.equal(bad.error, 'ArgumentException'); assert.match(bad.message, /Unknown tab id "page-999"/)
    const resume = await timed({ op: 'tabs', action: 'select', tab: 'page-3' })
    assert.equal(resume.ok, true, resume.message)
    assert.equal(resume.tab.id, 'page-3'); assert.equal(resume.tab.state, 'live')
    assert.equal(resume.resources.liveNativeTabs, 1)
    console.log('RESUME HIBERNATED page-3', `ms=${resume.wallMs}`, JSON.stringify(resume.session.title))

    // Memory-budget path is checked separately below; quiet the idle timer by
    // leaving this host promptly after quitting.
  })
  await assertNoPrivateBrowserProcesses('after quota host exit')

  // ---------------------------------------------------------------------------
  // Part 2: waking a hibernated foreground tab for find or scrolling must not
  // erase the saved original, cached metadata or the continuation cursor.
  // ---------------------------------------------------------------------------
  await withHost({
    DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS: '800',
    DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB: '0',
    DSH_BROWSER_SEARCH_MAX_TABS: '8',
  }, async ({ timed, waitForHibernate, dataDir }) => {
    const alpha = await timed({ op: 'fetch', url: `${baseUrl}/alpha`, browser: 'firefox' })
    assert.equal(alpha.ok, true, alpha.message)
    assert.equal(alpha.image.snapshot, true)
    assert.equal(alpha.image.nextSlice.y, 2048)
    const firefoxUserJs = readFileSync(join(dataDir, 'profiles', 'firefox', 'user.js'), 'utf8')
    assert.ok(firefoxUserJs.includes('user_pref("alerts.useSystemBackend", false);'), 'the private Firefox profile must never send native captures or crops to the Windows toast backend')
    assert.ok(firefoxUserJs.includes('user_pref("alerts.useSystemBackend.windows.notificationserver.enabled", false);'), 'the Windows notification server fallback is disabled as well')
    const originalWidth = alpha.image.pageWidth, originalHeight = alpha.image.pageHeight

    const idle = await waitForHibernate()
    assert.equal(idle.resources.liveBrowser, false)
    assert.equal(idle.efficiency.hibernatedSinceLastRequest, true)
    await assertNoPrivateBrowserProcesses('before find wake')

    // browser_find has to restore the URL in a fresh browser. The old
    // EnsureBrowser -> CloseBrowser path deleted the saved original here.
    const found = await timed({ op: 'find', text: 'alpha-marker', occurrence: 1 })
    assert.equal(found.ok, true, `find after hibernation failed: ${found.message}`)
    assert.equal(found.kind, 'find')
    assert.equal(found.session.browser, 'firefox')
    assert.equal(found.usedLiveBrowser, true)
    assert.equal(found.resources.liveBrowser, true)
    assert.equal(found.resources.liveNativeTabs, 1)
    assert.equal(found.match.highlighted, true, `find wake should outline its match: ${JSON.stringify(found.match)}`)
    assert.deepEqual(found.results, [], 'find response must not show old Google metadata')
    const afterFindPing = await timed({ op: 'ping' })
    assert.equal(afterFindPing.running.browser, 'firefox')
    assert.equal(afterFindPing.resources.liveBrowser, true)
    assert.equal(afterFindPing.efficiency.hibernatedSinceLastRequest, false, 'flag must not stay stuck after a successful live find')

    // Read-only views and the continuation cursor survived the wake.
    const regionAfterFind = await timed({ op: 'view', region: { x_percent: 0, y_percent: 0, width_percent: 100, height_percent: 10 } })
    assert.equal(regionAfterFind.ok, true, regionAfterFind.message)
    assert.equal(regionAfterFind.image.selection, 'region')
    assert.equal(regionAfterFind.image.pageWidth, originalWidth)
    assert.equal(regionAfterFind.image.pageHeight, originalHeight)
    assert.equal(regionAfterFind.image.croppedFromFullPage, true)
    const previewAfterFind = await timed({ op: 'view' })
    assert.equal(previewAfterFind.ok, true, previewAfterFind.message)
    assert.equal(previewAfterFind.image.snapshot, true)
    assert.deepEqual(previewAfterFind.image.nextSlice, { x: 0, y: 2048, width: originalWidth, height: Math.min(2048, originalHeight - 2048) }, 'find must leave the continuation cursor at the next unseen tile')
    assert.equal(existsSync(alpha.image.path), false, 'the old derived preview is transient; removing it must not remove the saved original')

    const idleAgain = await waitForHibernate()
    assert.equal(idleAgain.resources.liveBrowser, false)
    assert.equal(idleAgain.efficiency.hibernatedSinceLastRequest, true)
    await assertNoPrivateBrowserProcesses('before scroll wake')

    // Scrolling restores the same tab in a new browser process. It must also
    // keep the original, cursor and metadata. Only the response viewport is new.
    const scrolled = await timed({ op: 'view', scroll: 'down', pages: 1 })
    assert.equal(scrolled.ok, true, `scroll after hibernation failed: ${scrolled.message}`)
    assert.equal(scrolled.kind, 'view')
    assert.equal(scrolled.image.captureScope, 'current-browser-window')
    assert.equal(scrolled.image.fullPage, undefined)
    assert.equal(scrolled.resources.liveBrowser, true)
    assert.equal(scrolled.session.browser, 'firefox')
    const afterScrollPing = await timed({ op: 'ping' })
    assert.equal(afterScrollPing.resources.liveBrowser, true)
    assert.equal(afterScrollPing.efficiency.hibernatedSinceLastRequest, false, 'flag must clear after successful live scrolling')

    const regionAfterScroll = await timed({ op: 'view', region: { x_percent: 0, y_percent: 0, width_percent: 100, height_percent: 10 } })
    assert.equal(regionAfterScroll.ok, true, regionAfterScroll.message)
    assert.equal(regionAfterScroll.image.selection, 'region')
    assert.equal(regionAfterScroll.image.pageWidth, originalWidth)
    assert.equal(regionAfterScroll.image.pageHeight, originalHeight)
    assert.equal(regionAfterScroll.image.croppedFromFullPage, true, 'region must still read the saved native page after scrolling')
    const previewAfterScroll = await timed({ op: 'view' })
    assert.equal(previewAfterScroll.ok, true, previewAfterScroll.message)
    assert.equal(previewAfterScroll.image.snapshot, true)
    assert.deepEqual(previewAfterScroll.image.nextSlice, { x: 0, y: 2048, width: originalWidth, height: Math.min(2048, originalHeight - 2048) }, 'scrolling must not move the saved-image continuation cursor')

    const continuationAfterWake = await timed({ op: 'view', continuation: true })
    assert.equal(continuationAfterWake.ok, true, continuationAfterWake.message)
    assert.equal(continuationAfterWake.image.selection, 'continuation')
    assert.deepEqual(continuationAfterWake.image.regionPixels, { x: 0, y: 2048, width: originalWidth, height: originalHeight - 2048 })
    assert.equal(continuationAfterWake.image.nextSlice, null)
    assert.deepEqual(continuationAfterWake.results, alpha.results, 'cached metadata of the same tab stays attached after wake')
    assert.equal(continuationAfterWake.session.title, alpha.session.title)

    const wholeAfterWake = await timed({ op: 'view', full_page: true })
    assert.equal(wholeAfterWake.ok, true, wholeAfterWake.message)
    assert.equal(wholeAfterWake.image.fullPage, true)
    assert.equal(wholeAfterWake.image.selection, 'explicit-full')
    assert.equal(wholeAfterWake.image.width, originalWidth)
    assert.equal(wholeAfterWake.image.height, originalHeight)
    assert.equal(wholeAfterWake.image.browserNative, true)
    assert.equal(wholeAfterWake.image.captureEngine, 'firefox-built-in-screenshot')
    assert.equal(existsSync(wholeAfterWake.image.path), true, 'the native original must remain on disk for the whole-page read')
    console.log('HIBERNATION WAKE PRESERVES ORIGINAL', `find=${found.wallMs}ms`, `scroll=${scrolled.wallMs}ms`, `original=${originalWidth}x${originalHeight}`, `continuationY=${continuationAfterWake.image.regionPixels.y}`)
  })
  await assertNoPrivateBrowserProcesses('after wake regression host exit')

  // ---------------------------------------------------------------------------
  // Part 3: memory budget releases the browser even when idle hibernation is off.
  // ---------------------------------------------------------------------------
  await withHost({
    DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS: '-1',
    DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB: '1',
    DSH_BROWSER_SEARCH_MAX_TABS: '4',
  }, async ({ timed }) => {
    const started = await timed({ op: 'fetch', url: `${baseUrl}/alpha`, browser: 'firefox' })
    assert.equal(started.ok, true, started.message)
    assert.equal(started.tab.id, 'page-1')
    assert.equal(started.image.snapshot, true)
    assert.equal(started.resources.hibernateAfterResponse, true, 'a 1 MB budget must mark the completed response for release')
    // The release runs right after the response is flushed. Poll ping until
    // the browser tree is gone.
    let ping
    const deadline = Date.now() + 6000
    do {
      await sleep(150)
      ping = await timed({ op: 'ping' })
      if (!ping.ok) throw new Error(ping.message)
    } while (ping.resources.liveBrowser && Date.now() < deadline)
    assert.equal(ping.resources.liveBrowser, false)
    assert.equal(ping.resources.browserProcesses, 0)
    assert.equal(ping.efficiency.idleHibernateDisabled, true)
    assert.equal(ping.efficiency.hibernatedSinceLastRequest, true, 'memory-budget hibernation sets the since-last-request flag')
    assert.equal(ping.efficiency.lastHibernate.reason, 'memory-budget')
    assert.ok(ping.efficiency.lastHibernate.releasedProcesses >= 2)
    assert.equal(ping.efficiency.lastHibernate.foregroundTabId, 'page-1')
    await assertNoPrivateBrowserProcesses('after memory-budget hibernation')
    const offline = await timed({ op: 'view', continuation: true })
    assert.equal(offline.ok, true, offline.message)
    assert.equal(offline.image.continuation, true)
    assert.equal(offline.resources.liveBrowser, false, 'continuation after budget hibernation must stay offline')
    const listed = await timed({ op: 'tabs', action: 'list' })
    assert.equal(listed.tabs[0].id, 'page-1'); assert.equal(listed.tabs[0].state, 'hibernated')
    assert.equal(listed.resources.liveBrowser, false)
    console.log('MEMORY BUDGET HIBERNATE', `budgetMb=1`, `releasedProcesses=${ping.efficiency.lastHibernate.releasedProcesses}`, `offlineContinuationMs=${offline.wallMs}`)
  })
  await assertNoPrivateBrowserProcesses('after budget host exit')

  // ---------------------------------------------------------------------------
  // Part 4: if Firefox cannot finish its native full-page renderer, the tool
  // stays successful and returns a readable live viewport with a structured
  // captureFallback warning instead of surfacing a tool error notification.
  // The short preview timeout below forces that path deterministically.
  // ---------------------------------------------------------------------------
  await withHost({
    DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS: '-1',
    DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB: '0',
    DSH_BROWSER_SEARCH_FIREFOX_PREVIEW_TIMEOUT_MS: '1',
  }, async ({ timed }) => {
    const fallback = await timed({ op: 'fetch', url: `${baseUrl}/beta`, browser: 'firefox' })
    assert.equal(fallback.ok, true, `capture fallback must not turn into a failed tool call: ${fallback.message}`)
    assert.equal(fallback.kind, 'fetch')
    assert.equal(fallback.session.browser, 'firefox')
    assert.equal(fallback.session.title, 'Beta fixture — Mozilla Firefox')
    assert.equal(fallback.navigation.ok, true, 'the page itself loaded; only native full-page capture failed')
    assert.equal(fallback.image.captureScope, 'current-browser-window')
    assert.equal(fallback.image.fullPage, undefined, 'a fallback viewport must not claim to be a full-page original')
    assert.equal(fallback.image.snapshot, undefined)
    assert.equal(fallback.image.mediaType, 'image/png')
    assert.ok(fallback.image.width >= 1400 && fallback.image.width <= 1500)
    assert.ok(fallback.image.height >= 850 && fallback.image.height <= 950)
    assert.ok(existsSync(fallback.image.path))
    assert.equal(fallback.captureFallback.used, true)
    assert.equal(fallback.captureFallback.kind, 'live-viewport')
    assert.equal(fallback.captureFallback.reason, 'native-capture-failed')
    assert.match(fallback.captureFallback.nativeError, /full-page screenshot failed|did not finish rendering|native full-page/i)
    assert.match(fallback.captureFallback.message, /readable live viewport screenshot is returned instead/)
    assert.equal(fallback.tab.state, 'live')
    assert.equal(fallback.resources.liveBrowser, true)
    assert.ok(fallback.durationMs >= fallback.wallMs - 5000, 'durationMs still accounts for the failed attempts before fallback')
    const ping = await timed({ op: 'ping' })
    assert.equal(ping.running.browser, 'firefox')
    assert.equal(ping.resources.liveBrowser, true)
    assert.equal(ping.efficiency.hibernatedSinceLastRequest, false)
    console.log('NATIVE CAPTURE FALLBACK', `image=${fallback.image.width}x${fallback.image.height}`, `wall=${fallback.wallMs}ms`, `reported=${fallback.durationMs}ms`, JSON.stringify(fallback.captureFallback.nativeError).slice(0, 150))
  })
  await assertNoPrivateBrowserProcesses('after capture fallback host exit')
  console.log('tabs-and-efficiency: logical tabs, hibernation, offline views and LRU passed')
} catch (error) {
  failed = true
  console.error(error)
} finally {
  server.closeAllConnections?.()
  server.close()
}
if (failed) process.exitCode = 1
