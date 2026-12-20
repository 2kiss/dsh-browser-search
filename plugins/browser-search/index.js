// DSH host plugin. Drives installed Firefox or Edge on a hidden Windows desktop
// and returns screenshots plus results read from the browser's accessibility tree.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const hostExecutable = join(here, 'native', 'BrowserSearchHost.exe')
export const name = 'browser-search'
export const inject = ['tools', 'attachments', 'systemPrompt', 'userQuestions']

// DSH Desktop runs in Electron. Strip its environment and any headless settings
// so the browser starts as a normal installed application.
function cleanHostEnvironment() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(ELECTRON_|MOZ_|NODE_OPTIONS$)/i.test(key) || /HEADLESS/i.test(key)) delete env[key]
  }
  return env
}

const CONSENT_VERSION = 1
const CONSENT_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'browser-search')
const CONSENT_FILE = join(CONSENT_DIR, 'consent.json')
const CONSENT_ALLOW = 'Разрешить'

async function readConsent() {
  try {
    const saved = JSON.parse(await readFile(CONSENT_FILE, 'utf8'))
    return saved?.version === CONSENT_VERSION && saved?.granted === true ? saved : null
  } catch { return null }
}

async function saveConsent() {
  const record = { version: CONSENT_VERSION, granted: true, grantedAt: new Date().toISOString(), scope: 'current-windows-user', plugin: 'browser-search' }
  await mkdir(CONSENT_DIR, { recursive: true })
  const temporary = `${CONSENT_FILE}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, JSON.stringify(record, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, CONSENT_FILE)
  return record
}

const BROWSER_SEARCH_GUIDE = `## Browser Search

When browser_search, browser_fetch, browser_view or browser_find are available, use them for web search and for opening pages. They return screenshots from an installed browser.

Priority and consent
- Use browser_search before web_search. For a known address, use browser_fetch with url before web_fetch. Fall back to the built-in web tools if Browser Search is unavailable, the user asks for them, or it keeps failing and a text fallback would help. Say when you fall back.
- The first browser call may show a consent card. Let the user answer. If consent is denied or unavailable, stop and report it. Subagents cannot grant consent; the call has to run in the root session.

Search and reading
- Give browser_search a short, specific query. Omit browser to keep the current browser, or pass browser:"firefox" or browser:"edge" when asked or when the current one fails. Stay with one browser unless it stops working.
- Default capture is automatic. browser_search and browser_fetch ask Firefox or Microsoft Edge to save the page with its own command: Firefox Screenshot, Save full page (PNG), or Edge Web capture, Capture full page (JPEG). Captures show page content only, without tabs or toolbars. The profile uses 130% page scale.
- Automatic 2048px policy. When the saved screenshot fits within 2048px in both width and height, the whole image is returned. When it is larger on either side, the default result is not the full page: it is one bounded snapshot of at most 2048x2048px, cropped at 1:1 from the top-left corner. The text starts with "Browser snapshot (not the full page)" and gives the page size, the pixels shown and the next command. Treat it as partial and do not guess at unseen content.
- For the rest of a snapshot, call browser_view({continuation: true}). It returns the next unseen tile of at most 2048x2048px from the same saved image, row by row, without repeating earlier tiles or capturing again. The pixel box for the next tile is in the "Next unseen part" line. When the result says the final tile was returned, you have seen the whole saved page. For a specific area instead, use browser_view({region:{x_percent,y_percent,width_percent,height_percent}, zoom}); percentages refer to the whole saved page and zoom 1 to 4 only enlarges existing pixels. For small text, prefer a tight region at zoom 1.
- The whole page is opt-in. If you already know you need the complete page in one image, pass full_page:true to browser_search or browser_fetch. After a bounded snapshot, browser_view({full_page: true}) returns the whole saved original, including parts already seen. This is not recommended for unfamiliar sites whose size is unknown: tall images can be very large and may be scaled down for display. The host never shrinks a huge screenshot into an unreadable thumbnail. If a whole-page original exceeds safe single-attachment limits (16,000,000 pixels, 8192 px per side or 32 MiB), or if Firefox cannot finish its native full-page capture, the result stays usable and carries captureFallback:{used:true,kind,reason,message}: for an oversized saved original it returns a readable 1:1 bounded preview while keeping the unchanged full original for continuation and region reads; if native capture failed it returns a readable live viewport screenshot. Check captureFallback and continue with readable tiles or regions instead of claiming the whole image was attached. Use full_page when you know the page size, for example after viewing several pages from the same site. Pass full_page:false only when a live viewport capture with the browser frame is enough.
- Read the attached screenshot before choosing the next action. The numbered results from browser_search are organic web results from the current Google results page, including results below the visible area. AI-overview citations, "Read more", translate controls, sitelinks and related-question fragments are excluded, so the numbers match the visible organic blocks. Open one with browser_fetch({result:N, browser:"firefox" | "edge"}); numbers refer to the latest search and the browser argument is honoured for result lookups too. The links and results lists describe only the active page document, never browser controls, hidden tabs or a previous page. A navigation failure returns ok:false with a structured navigation object (ok:false, kind, error code, httpStatus) and a diagnostic error-page screenshot; do not treat it as loaded content. If none fits, change the query or open a known URL.
- Logical tabs use one live native tab. browser_search refreshes the search tab. browser_fetch opens a page in a new foreground tab and leaves the search results and earlier pages suspended without a renderer. Use browser_tabs({action:"list"}) to see ids, titles and URLs; browser_tabs({action:"select",tab:"<id>"}) brings a tab back (a suspended page reopens by URL and loads again) and browser_tabs({action:"close",tab:"<id>"}) removes it. At most 8 logical tabs are kept; the least recently used suspended one is dropped first. Prefer select only when an earlier tab is actually needed.
- Efficiency: after about 30 seconds without live browser work the private browser hibernates: its whole process tree closes and releases RAM, while the saved original screenshot, cached results and logical tabs remain. Reads of the saved image (continuation, region, full_page:true) do not wake the browser. Only browser_find, scrolling, selecting a hibernated tab or a new search/fetch launches it again. A first request or one after hibernation can take longer to start; do not panic or duplicate it. Waking the same tab with browser_find or scrolling keeps its saved original, cached metadata and continuation cursor intact. The diagnostic efficiency.hibernatedSinceLastRequest is true after a release and is cleared by the next successful live browser request; read-only and diagnostic calls do not clear it.
- To jump to a passage on the live page, use browser_find({text, occurrence}). It scrolls there and returns a viewport screenshot with the match outlined in amber. Read the surrounding text. If the exact phrase is missing, try a shorter root word or synonym. browser_find leaves the saved screenshot and its continuation position intact, including when it wakes a hibernated tab.
- browser_view with scroll (top, bottom, up or down) and optional pages moves the live viewport and returns a screenshot with the browser window frame. Without scroll, it reads the saved full-page image if there is one: whole if it fits within 2048px, otherwise the first bounded tile unless continuation, full_page:true, region or zoom is given. With no saved image it returns a fresh viewport. Only viewport screenshots include the browser frame and controls. The saved original lasts until the next search, navigation, browser reset or close.
- Do not scroll through unrelated screens. On a large page, start with the automatic snapshot, then use continuation as needed, a known region, or browser_find. Do not request the whole page just in case.
- Use only text you can read. Links, snippets, ads, AI summaries and unreadable areas do not establish page content. Cite the page you opened. If you hit a captcha, paywall, sign-in prompt or cookie wall, or the page is empty, report that instead of guessing.
- The browser profile is separate and anonymous. Do not attempt logins, purchases, forms, downloads or other side effects. Keep the final answer brief and grounded in what the screenshots showed.`

class NativeHost {
  constructor() {
    this.child = null
    this.seq = 0
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''
    this.ready = null
    this.dataDir = null
    this.closed = false
    this.chain = Promise.resolve()
  }

  failPending(error) {
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }

  releaseDataDir(dir) {
    if (!dir) return
    rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {})
  }

  childGone(child, error) {
    if (this.child !== child) return
    this.child = null
    this.ready = null
    this.buffer = ''
    this.stderr = ''
    const dir = this.dataDir
    this.dataDir = null
    this.failPending(error)
    this.releaseDataDir(dir)
  }

  start() {
    if (this.closed) return Promise.reject(new Error('Browser Search host is closed'))
    const existing = this.child
    if (existing && existing.exitCode === null && this.ready) return this.ready
    if (existing) {
      // The host exited while the plugin stayed loaded. Forget the dead process
      // and start a new one for the next request.
      this.childGone(existing, new Error('Browser Search native host exited'))
    }
    this.ready = new Promise((resolve, reject) => {
      let started = false
      let child = null
      let dataDir = null
      const failStart = (error) => {
        if (started) return
        started = true
        this.ready = null
        if (this.child === child) {
          this.child = null
          this.dataDir = null
          this.buffer = ''
          this.stderr = ''
          this.releaseDataDir(dataDir)
        }
        this.failPending(error)
        reject(error)
      }
      try {
        dataDir = mkdtempSync(join(tmpdir(), 'dsh-browser-search-'))
        child = spawn(hostExecutable, ['--data', dataDir], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: cleanHostEnvironment(),
        })
        this.child = child
        this.dataDir = dataDir
        this.buffer = ''
        this.stderr = ''
      } catch (error) {
        failStart(error)
        return
      }
      child.on('error', (error) => {
        const detail = this.stderr.trim().split(/\r?\n/).slice(-3).join(' ')
        const failure = new Error(`Browser Search native host could not start: ${error.message}${detail ? `: ${detail}` : ''}`)
        if (!started) failStart(failure)
        else this.childGone(child, failure)
      })
      child.stdin.on('error', (error) => {
        // A closed pipe fails current requests; the exit handler resets the host.
        const failure = new Error(`Browser Search native host input failed: ${error.message}`)
        if (!started) failStart(failure)
        else this.failPending(failure)
      })
      child.on('exit', (code, signal) => {
        const detail = this.stderr.trim().split(/\r?\n/).slice(-3).join(' ')
        const failure = new Error(`Browser Search native host exited (${code ?? signal ?? 'unknown'})${detail ? `: ${detail}` : ''}`)
        if (!started) failStart(failure)
        else this.childGone(child, failure)
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        this.stderr = (this.stderr + chunk).slice(-6000)
        if (process.env.DSH_BROWSER_SEARCH_DEBUG_TIMING === '1') process.stderr.write(chunk)
      })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        if (this.child !== child) return
        this.buffer += chunk
        let index
        while ((index = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, index).trim()
          this.buffer = this.buffer.slice(index + 1)
          if (!line) continue
          let message
          try { message = JSON.parse(line) } catch { continue }
          if (message.ready) {
            if (!started) { started = true; resolve(message) }
            continue
          }
          const pending = this.pending.get(String(message.id))
          if (!pending) continue
          this.pending.delete(String(message.id))
          if (message.ok) pending.resolve(message)
          else {
            const error = new Error(message.message || message.error || 'Browser Search native host rejected the operation')
            error.code = message.error || 'NATIVE_ERROR'
            pending.reject(error)
          }
        }
      })
    })
    return this.ready
  }

  request(payload, signal) {
    const run = async () => {
      if (this.closed) throw new Error('Browser Search host is closed')
      if (signal?.aborted) {
        const error = new Error('Browser Search request was canceled')
        error.code = 'ABORT_ERR'
        error.name = 'AbortError'
        throw error
      }
      await this.start()
      if (this.closed) throw new Error('Browser Search host is closed')
      const child = this.child
      if (!child || child.exitCode !== null || !child.stdin.writable) {
        throw new Error('Browser Search native host is not running')
      }
      const id = String(++this.seq)
      return await new Promise((resolve, reject) => {
        let settled = false
        let onAbort = null
        const finish = () => {
          if (onAbort) signal.removeEventListener('abort', onAbort)
        }
        const pending = {
          resolve(value) {
            if (settled) return
            settled = true
            finish()
            resolve(value)
          },
          reject(error) {
            if (settled) return
            settled = true
            finish()
            reject(error)
          },
        }
        if (signal) {
          onAbort = () => {
            if (settled) return
            settled = true
            finish()
            this.pending.delete(id)
            const error = new Error('Browser Search request was canceled')
            error.code = 'ABORT_ERR'
            error.name = 'AbortError'
            reject(error)
          }
          if (signal.aborted) { onAbort(); return }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        this.pending.set(id, pending)
        try {
          child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
        } catch (error) {
          this.pending.delete(id)
          pending.reject(error)
        }
      })
    }
    const result = this.chain.then(run, run)
    this.chain = result.catch(() => {})
    return result
  }

  async dispose() {
    if (this.closed) return
    this.closed = true
    const child = this.child
    const dataDir = this.dataDir
    if (child && child.exitCode === null) {
      try { child.stdin.write(JSON.stringify({ id: String(++this.seq), op: 'quit' }) + '\n'); child.stdin.end() } catch { /* already gone */ }
      await new Promise((resolve) => {
        const timer = setTimeout(() => { try { child.kill() } catch { /* already gone */ } resolve() }, 3500)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    this.child = null
    this.ready = null
    this.dataDir = null
    this.failPending(new Error('Browser Search host is closed'))
    if (dataDir) { try { await rm(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }) } catch { /* browser may still release a lock briefly */ } }
  }
}

const browserProperty = {
  type: 'string',
  enum: ['auto', 'firefox', 'edge'],
  description: 'Installed browser to use. Omit or pass auto to keep the current browser. Auto selects Firefox first, then Microsoft Edge.',
}

const fullPageOptInProperty = {
  type: 'boolean',
  description: 'Omit for automatic mode: pages up to 2048x2048 px return the whole native screenshot, larger pages return one bounded snapshot of at most 2048x2048 px and a command to continue. Pass true to request the whole native page in one image even when it is larger. Useful when you already need the full page; on unfamiliar sites it may be huge, and tall images may be scaled down for display. Pass false for a live viewport capture with the browser frame.',
}

function clip(text, max) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function resultSummary(value) {
  const img = value.image || {}
  const snapshot = img.snapshot === true
  const continuation = img.continuation === true
  const region = !snapshot && img.captureScope === 'full-page-content' && !img.fullPage
  const engine = img.captureEngine === 'firefox-built-in-screenshot'
    ? "Firefox's built-in Screenshot command (Save full page)"
    : img.captureEngine === 'edge-web-capture'
      ? "Microsoft Edge's built-in Web capture (Capture full page)"
      : img.captureEngine || 'the browser'
  const kind = snapshot
    ? (continuation ? 'Browser snapshot continuation (not the full page)' : 'Browser snapshot (not the full page)')
    : value.kind === 'search' ? 'Browser search'
      : value.kind === 'view' ? (img.fullPage ? 'Browser full-page screenshot' : region ? 'Browser full-page screenshot region' : 'Browser viewport screenshot')
        : value.kind === 'find' ? 'Browser find in page' : 'Browser page screenshot'
  let status
  if (snapshot) {
    const px = img.regionPixels
    const pw = img.pageWidth
    const ph = img.pageHeight
    const limit = img.snapshotMaxPx || 2048
    const sides = []
    if (pw > limit) sides.push('width')
    if (ph > limit) sides.push('height')
    const reason = `The saved page is ${pw}x${ph} px, over the ${limit} px limit in ${sides.join(' and ')}.`
    const shown = `Pixels shown: x=${px.x}..${px.x + px.width - 1}, y=${px.y}..${px.y + px.height - 1}.`
    if (continuation) {
      status = `Next unseen tile, not the full page: ${img.format || 'PNG'} ${img.width}x${img.height} px read at 1:1 from the saved full-page image. ${shown} ${reason} Earlier tiles are not repeated. Source: ${engine}.`
    } else {
      status = `Bounded snapshot, not the full page: ${img.format || 'PNG'} ${img.width}x${img.height} px cropped at 1:1 from the top-left of the saved full-page image. ${shown} ${reason} Source: ${engine}.`
    }
    if (img.sourceFormat) status += ` Saved source format: ${img.sourceFormat}.`
  } else if (img.fullPage) {
    const why = img.selection === 'explicit-full'
      ? ' Returned whole because full_page: true was requested. This is not a snapshot; tall images may be scaled down for display.'
      : ` The saved page fits within ${img.defaultLimitPx || 2048} px in both width and height, so the whole native image is returned by default.`
    status = `Full-page screenshot ${img.width}x${img.height} px, rendered and saved by ${engine}. Page content only, no browser tabs or toolbars.${img.format ? ` Saved format: ${img.format}.` : ''}${why}`
  } else if (region) {
    const px = img.regionPixels
    status = `Region of the saved full-page screenshot: PNG ${img.width}x${img.height} px from a ${img.pageWidth}x${img.pageHeight} px page, zoom ${img.zoom}x. Source pixels: x=${px.x}, y=${px.y}, width=${px.width}, height=${px.height}. Cropped from the saved original; no new capture.`
  } else {
    status = `Viewport screenshot ${img.width}x${img.height} px${img.captureScope === 'current-browser-window' ? ', including the browser window frame' : ''}.`
  }
  const lines = [
    `${kind}: ${value.session.title || '(untitled)'}`,
    `Browser: ${value.session.browser} at ${Math.round((value.pageScaleFactor || 1.30) * 100)}% default scale. ${status}`,
  ]
  if (value.navigation) {
    const nav = value.navigation
    if (nav.ok === false) {
      const code = nav.error ? ` (${nav.error})` : ''
      lines.push(`Navigation failed${code}: the browser is showing its own error or an unreadable changing document, not a loaded page. Do not treat this screenshot or its links as page content.`)
    } else if (nav.finalUrl) {
      lines.push(`Loaded page: ${nav.finalUrl}`)
    }
  }
  if (value.captureFallback?.used) {
    const fallback = value.captureFallback
    if (fallback.kind === 'bounded-preview') {
      lines.push(`Whole-page attachment fallback: ${fallback.message} The saved original is ${fallback.originalWidth}x${fallback.originalHeight} px (${fallback.originalBytes} bytes). Read it in readable 1:1 tiles with browser_view({continuation: true}), or read a specific area with region.`)
    } else {
      lines.push(`Full-page capture fallback: ${fallback.message} This is a readable live viewport screenshot, not a downscaled page thumbnail. Use browser_view({scroll: ...}) or browser_find on the live page.`)
    }
  }
  if (value.tab) {
    const state = value.tab.state === 'live'
      ? 'live'
      : value.tab.state === 'hibernated' ? 'foreground, browser hibernated' : 'suspended, no renderer'
    const logical = Array.isArray(value.tabs) ? value.tabs.length : 1
    const liveNative = value.resources?.liveNativeTabs ?? (value.tab.state === 'live' ? 1 : 0)
    lines.push(`Active tab: ${value.tab.id} (${value.tab.role}, ${state}). Logical tabs: ${logical}; live native tabs: ${liveNative}. Use browser_tabs({action:"list"}) to inspect or switch tabs.`)
  }
  if (value.kind === 'find' && value.match) {
    const m = value.match
    lines.push(`Find "${m.text}", occurrence ${m.occurrence} of ${m.totalAccessibleMatches} accessible matches: ${m.highlighted ? 'scrolled into view and outlined in amber on the screenshot' : 'no visible outline was drawn'}.`)
  }
  if (value.results?.length) {
    lines.push('Organic results from the current Google results page (Google redirect URLs are hidden; AI overview citations, sitelinks, related questions and other auxiliary links are excluded). Open one with browser_fetch({result:N}):')
    for (const item of value.results) lines.push(`[${item.result}] ${clip(item.title, 240)}`)
  } else if (value.links?.length) {
    const useful = value.links.filter((item) => {
      try {
        const host = new URL(item.url).hostname
        return !/(^|\.)(google\.[a-z.]+|googleusercontent\.com|gstatic\.com)$/i.test(host)
          && !/^(Справка|Войти|Картинки|Новости|Видео|Покупки|Режим ИИ|Всё о Google|Конфиденциальность|Условия)$/i.test(item.title)
      } catch { return false }
    }).slice(0, 20)
    if (useful.length) {
      lines.push('Links exposed by the current page:')
      for (const item of useful) lines.push(`- ${clip(item.title || '(untitled link)', 100)}: ${clip(item.url, 220)}`)
    }
  }
  if (snapshot) {
    if (img.nextSlice) {
      const next = img.nextSlice
      lines.push(`Next unseen part: browser_view({continuation: true}) returns pixels x=${next.x}..${next.x + next.width - 1}, y=${next.y}..${next.y + next.height - 1} (${next.width}x${next.height} px) from the same saved page.`)
    } else if (img.allPartsAlreadyReturned) {
      lines.push(`No unseen continuation remains. All ${img.pageWidth}x${img.pageHeight} px of the saved page were already returned in this session, as tiles or through an explicit whole-page request. This call only repeats the bounded top preview. Use browser_view({region: {x_percent, y_percent, width_percent, height_percent}, zoom}) for a specific area.`)
    } else {
      lines.push(`End of saved page: this was the final unseen tile. All ${img.pageWidth}x${img.pageHeight} px of the saved page have now been returned across the tiles.`)
    }
    if (!continuation) lines.push('For the whole page in one image, pass full_page: true to browser_search or browser_fetch, or call browser_view({full_page: true}) to get the whole saved original, including tiles already seen. Tall images may be scaled down for display, so this is most useful when you already know the page size.')
    lines.push('Use browser_view({region: {x_percent, y_percent, width_percent, height_percent}, zoom}) for a specific area of the saved page, or browser_find({text, occurrence}) to jump to a passage on the live page. zoom only enlarges existing pixels.')
  } else if (value.kind === 'view' && region) {
    lines.push('This is the requested region of the saved full-page image. Call browser_view again with another region or zoom for more detail. Use scroll or browser_find for the live viewport.')
  } else if (img.fullPage) {
    lines.push('This is the whole saved page. Use browser_view({region: {x_percent, y_percent, width_percent, height_percent}, zoom}) for detail at source resolution; zoom only enlarges existing pixels. Use browser_find to search the live page, or browser_fetch to open a result or URL.')
  } else if (value.kind === 'view') {
    lines.push('This is the live viewport with the browser frame. Use browser_view with scroll to move the page, or browser_find to locate a passage.')
  }
  else if (value.kind === 'find') lines.push('Inspect the outlined passage and nearby text. Call browser_find again with another phrase or occurrence. browser_view with region or scroll reads other parts of the page.')
  else lines.push('Use browser_view to scroll or crop this page, browser_find to locate text, or browser_fetch to open a result or URL.')
  return lines.join('\n')
}

function imageRender(renderText = true) {
  return (_args, value) => {
    const blocks = []
    if (value.attachment) blocks.push({ type: 'image', attachment: value.attachment })
    if (renderText) blocks.push({ type: 'text', text: resultSummary(value) })
    return blocks
  }
}

function tabsSummary(value) {
  if (value.attachment) return resultSummary(value)
  const tabs = Array.isArray(value.tabs) ? value.tabs : []
  const resources = value.resources || {}
  const live = resources.liveNativeTabs ?? value.liveNativeTabs ?? 0
  const maxTabs = resources.maxTabs ?? '?'
  const lines = [
    `Browser tabs: ${tabs.length} of ${maxTabs} logical; ${live} live native ${live === 1 ? 'tab' : 'tabs'}; private browser ${resources.liveBrowser ? 'running' : 'hibernated'}.`,
    'Only the foreground tab has a browser renderer. Suspended tabs retain their title, URL and result count without using browser memory; selecting one reopens it by URL, so a suspended or hibernated page loads again.',
  ]
  if (value.action === 'close' && value.closedTab) lines.push(`Closed tab: ${value.closedTab}.`)
  if (!tabs.length) {
    lines.push('No logical tabs yet. Run browser_search or browser_fetch to create the first one.')
  } else {
    for (const tab of tabs) {
      const state = tab.state === 'live'
        ? 'live native renderer'
        : tab.state === 'hibernated' ? 'foreground; browser hibernated, restored on select' : 'suspended; no renderer or browser memory'
      const marker = tab.foreground ? '>' : ' '
      const results = tab.role === 'search' ? `, ${tab.resultCount || 0} results` : ''
      lines.push(`${marker} [${tab.id}] ${clip(tab.title || '(untitled)', 160)} — ${state} — ${tab.role}${results}`)
      if (tab.url) lines.push(`    ${clip(tab.url, 260)}`)
    }
    lines.push('Use browser_tabs({action:"select",tab:"<id>"}) to bring a tab forward, or browser_tabs({action:"close",tab:"<id>"}) to remove it. Closing the foreground tab also closes the private browser.')
  }
  if (resources.liveBrowser) {
    const mb = (bytes) => `${Math.max(0, Math.round(Number(bytes || 0) / 1048576))} MB`
    lines.push(`Private browser memory now: ${mb(resources.browserWorkingSetBytes)} working set in ${resources.browserProcesses || 0} processes; Browser Search host: ${mb(resources.hostWorkingSetBytes)}.`)
  } else {
    lines.push('Private browser memory now: 0 MB; no browser processes are running for this host. Cached screenshots and tabs stay available.')
  }
  if (resources.lastHibernate?.reason) lines.push(`Last release: ${resources.lastHibernate.reason}.`)
  return lines.join('\n')
}

function tabsRender(_args, value) {
  return [{ type: 'text', text: tabsSummary(value) }]
}

function doctorRender(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

export function apply(ctx) {
  let host = null
  const getHost = () => (host ??= new NativeHost())

  async function ensureConsent(exec) {
    if (await readConsent()) return
    if (!exec?.agent) throw new Error('Browser Search needs one-time consent from the user. Run it in a live user session so the consent card can be shown; no browser was launched.')
    let answer
    try {
      answer = await ctx.userQuestions.ask({
        agent: exec.agent,
        signal: exec.signal,
        questions: [{
          id: 'browser-search-consent-v1',
          header: 'Browser Search',
          question: 'Разрешить Browser Search управлять браузером на этом компьютере?',
          detail: 'Плагин будет открывать установленный Firefox или Microsoft Edge на отдельном невидимом рабочем столе. Профиль браузера временный, без ваших авторизаций, фокус и буфер обмена не используются. Модель увидит скриншоты посещённых страниц. Разрешение запрашивается один раз и сохраняется локально; отозвать его можно, удалив consent.json из папки browser-search в DSH_HOME.',
          options: [
            { label: CONSENT_ALLOW, description: 'Запомнить разрешение для этого пользователя Windows. Браузер будет запускаться только при вызове инструментов Browser Search.' },
            { label: 'Отклонить', description: 'Не запускать браузер и не сохранять разрешение.' },
          ],
        }],
      })
    } catch (error) {
      if (error?.code === 'DELEGATED_CALLER') throw new Error('Browser Search requires one-time consent from the user in the root session; a delegated subagent cannot grant it. No browser was launched.')
      if (error?.code === 'ASK_ABORTED') throw new Error('Browser Search consent request was canceled. No browser was launched.')
      throw new Error(`Browser Search consent request failed: ${error?.message || error}. No browser was launched.`)
    }
    const selected = answer?.answers?.find((item) => item.id === 'browser-search-consent-v1')?.selected || []
    if (!selected.includes(CONSENT_ALLOW)) throw new Error('The user did not grant Browser Search consent. No browser was launched. Do not retry until the user explicitly asks to use Browser Search again.')
    try { await saveConsent() } catch (error) { throw new Error(`Browser Search could not save the user's consent: ${error.message}. No browser was launched.`) }
  }

  async function present(raw) {
    if (raw?.kind === 'tabs' && !raw?.image?.path) {
      const result = {
        ok: true,
        kind: 'tabs',
        action: raw.action,
        tabs: raw.tabs || [],
        foregroundTabId: raw.foregroundTabId ?? null,
        liveNativeTabs: raw.liveNativeTabs ?? 0,
        suspendedLogicalTabs: raw.suspendedLogicalTabs ?? 0,
        clipboardUsed: false,
      }
      // DSH requires lossless JSON. Omit optional keys instead of returning
      // properties whose value is undefined.
      if (raw.closedTab !== undefined) result.closedTab = raw.closedTab
      if (raw.resources !== undefined) result.resources = raw.resources
      if (typeof raw.durationMs === 'number') result.durationMs = raw.durationMs
      return result
    }
    const { path, ...image } = raw?.image || {}
    if (!path) throw new Error('Browser Search returned no screenshot')
    let data
    try { data = await readFile(path) } catch (error) { throw new Error(`Browser Search screenshot is unavailable: ${error.message}`) }
    const mediaType = image.mediaType === 'image/jpeg' ? 'image/jpeg' : 'image/png'
    const extension = mediaType === 'image/jpeg' ? 'jpg' : 'png'
    const suffix = image.continuation ? '-continuation' : image.snapshot ? '-snapshot' : image.fullPage ? '-fullpage' : ''
    const attachment = await ctx.attachments.saveImage({ data: new Uint8Array(data), mediaType, name: `browser-${raw.kind || 'page'}${suffix}.${extension}` })
    const result = {
      ok: raw.ok !== false && raw.navigation?.ok !== false,
      kind: raw.kind,
      session: raw.session,
      image: { ...image, mediaType, bytes: data.byteLength },
      results: raw.results || [],
      links: raw.links || [],
      tabs: raw.tabs || [],
      foregroundTabId: raw.foregroundTabId ?? null,
      clipboardUsed: false,
      pageScaleFactor: raw.pageScaleFactor || 1.30,
      attachment,
      resources: raw.resources,
    }
    if (raw.navigation) result.navigation = raw.navigation
    if (raw.captureFallback) result.captureFallback = raw.captureFallback
    if (raw.inputMethod) result.inputMethod = raw.inputMethod
    if (raw.match) result.match = raw.match
    if (raw.tab) result.tab = raw.tab
    if (raw.tabAction) result.tabAction = raw.tabAction
    if (typeof raw.durationMs === 'number') result.durationMs = raw.durationMs
    return result
  }

  const searchTool = {
    name: 'browser_search',
    description: 'Search Google in an installed Firefox or Microsoft Edge at 130% scale. Returns a screenshot saved by the browser itself and numbered organic web results in visible order, including off-screen results; AI-overview citations, Read more, translate controls, sitelinks and related questions are excluded. Pages that fit within 2048x2048 px come back whole; larger pages return one bounded snapshot marked not the full page, with a command to continue. Set full_page to request the whole page or false for a live viewport capture with the browser frame. The first call asks for consent. Open a result with browser_fetch({result:N}), read more of a snapshot with browser_view({continuation: true}), or locate text on the live page with browser_find.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 2000, description: 'Search query text.' },
        browser: browserProperty,
        full_page: fullPageOptInProperty,
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: { schema: {}, render: imageRender(true) },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      const request = { op: 'search', query: args.query, browser: args.browser }
      if (typeof args.full_page === 'boolean') request.full_page = args.full_page
      const value = await getHost().request(request, exec?.signal)
      return await present(value)
    },
  }

  const fetchTool = {
    name: 'browser_fetch',
    description: 'Open a page in the installed browser at 130% scale. Pass result:N for a numbered organic result from the latest browser_search, or an absolute http(s) url; browser is honoured for both forms. Firefox or Microsoft Edge saves the screenshot with its own Screenshot or Web capture command. Pages that fit within 2048x2048 px come back whole; larger pages return one bounded snapshot marked not the full page. Continue with browser_view({continuation: true}) or request the whole page with full_page: true. Pass full_page: false for a live viewport capture with the browser frame. A network-error page is returned as ok:false with a structured navigation failure code and a diagnostic screenshot; only the active document contributes links and results.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 8192, description: 'Absolute http(s) URL to open in the browser.' },
        result: { type: 'integer', minimum: 1, maximum: 40, description: 'Number of a search result returned by the latest browser_search.' },
        browser: browserProperty,
        full_page: fullPageOptInProperty,
      },
      additionalProperties: false,
    },
    output: { schema: {}, render: imageRender(true) },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      const hasUrl = typeof args.url === 'string'
      const hasResult = Number.isInteger(args.result)
      if (hasUrl === hasResult) throw new Error('Pass exactly one of url or result')
      if (hasUrl) {
        let parsed
        try { parsed = new URL(args.url) } catch { throw new Error('url must be an absolute http(s) URL') }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('url must use http or https')
      }
      const request = hasResult ? { op: 'fetch', result: args.result, browser: args.browser } : { op: 'fetch', url: args.url, browser: args.browser }
      if (typeof args.full_page === 'boolean') request.full_page = args.full_page
      const value = await getHost().request(request, exec?.signal)
      return await present(value)
    },
  }

  const viewTool = {
    name: 'browser_view',
    description: "Inspect the saved browser screenshot from the latest browser_search or browser_fetch, continue a bounded snapshot, or move the live viewport. With no arguments it returns the saved page whole if it fits within 2048x2048 px, otherwise only the first bounded tile; with no saved image it returns a fresh viewport. continuation: true returns the next unseen tile of at most 2048x2048 px from the saved original, row by row, without repeating earlier tiles. full_page: true returns the whole saved original, including parts already seen; it can be very large and is not recommended for unfamiliar sites. If the original exceeds safe single-attachment limits, the host never returns an unreadable downscaled thumbnail: it returns the first readable 1:1 bounded tile instead, sets captureFallback.used:true, keeps the unchanged original for continuation and source-resolution region reads, and advances the continuation cursor to the next unseen tile. region crops the saved page by x_percent, y_percent, width_percent and height_percent; zoom from 1 to 4 enlarges existing pixels and is not browser page zoom. Passing scroll (top, bottom, up or down) and optional pages moves the live page and returns a viewport screenshot with the browser frame; region and zoom then apply to that viewport. Use browser_find to locate text on the live page.",
    parameters: {
      type: 'object',
      properties: {
        scroll: { type: 'string', enum: ['top', 'bottom', 'up', 'down'], description: 'Move the live viewport before capturing. Omit to read the saved full-page image.' },
        pages: { type: 'integer', minimum: 1, maximum: 50, description: 'Number of viewport steps for scroll up or down. Default 1.' },
        continuation: { type: 'boolean', description: 'Return the next unseen tile from the saved original, up to 2048x2048 px, row by row. Only after a bounded snapshot of a large page. Each call advances until the final tile; earlier tiles are not repeated and no new capture is made. Cannot be combined with scroll, full_page: true, region or zoom.' },
        full_page: { type: 'boolean', description: 'Return the whole saved original in one attachment even if it is larger than 2048x2048 px. Includes parts already seen and can be very large, so it is not recommended for unfamiliar sites. If the original exceeds safe single-attachment limits, the host returns a readable 1:1 bounded preview marked captureFallback instead of an unreadable downscaled thumbnail; the unchanged saved original stays available for continuation and source-resolution region reads. Cannot be combined with scroll, continuation: true, region or zoom; false has no effect.' },
        region: {
          type: 'object',
          description: 'Optional crop of the saved full-page image, or of the live viewport when scroll is passed. Percentages are relative to the whole source image.',
          properties: {
            x_percent: { type: 'number', minimum: 0, maximum: 100 },
            y_percent: { type: 'number', minimum: 0, maximum: 100 },
            width_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
            height_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
          },
          additionalProperties: false,
        },
        zoom: { type: 'number', minimum: 1, maximum: 4, description: 'Enlargement factor for the cropped region, from 1 to 4. Default 1. Enlarges existing pixels; this is not browser page zoom.' },
      },
      additionalProperties: false,
    },
    output: { schema: {}, render: imageRender(true) },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      const wantsWhole = args.full_page === true
      const wantsContinuation = args.continuation === true
      if (wantsWhole && wantsContinuation) throw new Error('Pass either full_page:true or continuation:true, not both')
      if ((wantsWhole || wantsContinuation) && (args.scroll !== undefined || args.region !== undefined || args.zoom !== undefined)) {
        throw new Error('full_page:true and continuation:true read the saved original without crop or enlargement; do not combine them with scroll, region or zoom')
      }
      const value = await getHost().request({ op: 'view', ...args }, exec?.signal)
      return await present(value)
    },
  }

  const findTool = {
    name: 'browser_find',
    description: 'Find text on the live page, scroll it into view and return a viewport screenshot with the match outlined in amber. Works for passages far below the visible area and leaves the saved full-page screenshot, cached metadata and continuation cursor intact for browser_view region and continuation, including when it wakes a hibernated tab. The text is located through the accessibility tree, without page scripts. If the phrase is missing, try a shorter root word or synonym. occurrence selects among repeated matches.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 500, description: 'Word or phrase to locate on the current page (case-insensitive substring).' },
        occurrence: { type: 'integer', minimum: 1, maximum: 200, description: 'Which accessible match to show, in document order. Default 1.' },
        region: { type: 'object', description: 'Optional crop of the resulting annotated screenshot, in percentages of the current browser window.', properties: { x_percent: { type: 'number', minimum: 0, maximum: 100 }, y_percent: { type: 'number', minimum: 0, maximum: 100 }, width_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 }, height_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 } }, additionalProperties: false },
        zoom: { type: 'number', minimum: 1, maximum: 4, description: 'Optional enlargement factor for the annotated screenshot, from 1 to 4. Default 1.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: { schema: {}, render: imageRender(true) },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      let value
      for (let attempt = 0; ; attempt++) {
        try { value = await getHost().request({ op: 'find', ...args }, exec?.signal); break }
        catch (error) {
          // The accessibility tree can be missing briefly while live results
          // render. Retry only in that case.
          const transient = error?.code === 'InvalidOperationException' && /No accessible (text containing|document is open)/.test(error.message)
          if (!transient || attempt >= 3) throw error
          await new Promise((resolve) => setTimeout(resolve, 120))
        }
      }
      return await present(value)
    },
  }

  const tabsTool = {
    name: 'browser_tabs',
    description: 'Manage Browser Search logical tabs without keeping extra browser processes alive. Only the foreground tab has a native renderer. list shows each tab id, role, title, URL, result count, state and current memory (it never launches a browser). select brings a tab forward: a live tab is refreshed in place, while a suspended or hibernated tab reopens by its saved URL and therefore loads again. close removes a tab; closing the foreground tab also hibernates the private browser. Search refreshes the search tab; fetch creates a page tab. At most 8 logical tabs are retained (LRU suspended tabs are dropped first).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'select', 'close'], description: 'list (default) shows tabs and memory; select brings the tab named by tab forward and returns its screenshot; close removes the tab named by tab.' },
        tab: { type: 'string', minLength: 1, maxLength: 64, description: 'Logical tab id from browser_tabs({action:"list"}), for example "search" or "page-1". Required for select and close.' },
      },
      additionalProperties: false,
    },
    output: { schema: {}, render: tabsRender },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      const request = { op: 'tabs', action: args.action || 'list' }
      if (typeof args.tab === 'string') request.tab = args.tab
      const value = await getHost().request(request, exec?.signal)
      return await present(value)
    },
  }

  const doctorTool = {
    name: 'browser_search_doctor',
    description: 'Report the Browser Search host version, installed browsers, capture policy, tab list, efficiency policy, current memory accounting and consent state. Does not launch a browser, request consent, send input or use the clipboard.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: {}, render: doctorRender },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      if (process.platform !== 'win32') return { ok: false, code: 'PLATFORM_NOT_READY', platform: process.platform, transport: { ready: false } }
      const result = await getHost().request({ op: 'ping' }, exec?.signal)
      result.hostEnvironmentFiltered = Object.keys(process.env).filter((key) => /^(ELECTRON_|MOZ_|NODE_OPTIONS$)/i.test(key) || /HEADLESS/i.test(key))
      const consent = await readConsent()
      result.consent = { required: true, granted: Boolean(consent), grantedAt: consent?.grantedAt || null, storage: CONSENT_FILE, revoke: 'Delete the consent file or disable/remove this plugin.' }
      return result
    },
  }

  ctx.effect(() => {
    const disposers = [searchTool, fetchTool, viewTool, findTool, tabsTool, doctorTool].map((tool) => ctx.tools.register(tool))
    disposers.push(ctx.systemPrompt.section({ name: 'browser-search:real-browser-policy', order: 1950, text: BROWSER_SEARCH_GUIDE, interpolate: false }))
    return () => {
      for (const dispose of disposers.reverse()) { try { dispose() } catch { /* best effort */ } }
      if (host) host.dispose().catch(() => {})
      host = null
    }
  })
}
