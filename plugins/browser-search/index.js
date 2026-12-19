// Browser Search — DSH Host plugin.
// Drives an installed Firefox or Microsoft Edge on a private non-displayed
// Windows desktop. The model observes screenshots, never a text rendering of a page.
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

// DSH Desktop itself runs in Electron. Never pass Electron/Node or headless-browser
// controls from that process to the native host and then to a newly launched browser.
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

When browser_search, browser_fetch, browser_view or browser_find are available, use them for web lookups and for opening pages. They return screenshots from a real installed browser.

Priority and consent
- For web search, use browser_search before web_search. For a known URL, use browser_fetch with url before web_fetch. Use built-in web tools if Browser Search is unavailable, the user asks for them, or it keeps failing and a text fallback would still help. Tell the user when you fall back.
- The first browser call may open a consent card. Call the tool and let the user answer. Do not claim approval unless the tool succeeded. If consent is denied or unavailable, stop and report it. Subagents cannot grant consent; the call must run in the user's root session.

Search and reading
- Give browser_search({query}) a short, specific query. Omit browser to keep the current browser, or pass browser:"firefox"|"edge" when requested or when the current browser fails. Keep one browser for the task unless it stops working.
- Default capture is automatic. browser_search and browser_fetch ask Firefox or Microsoft Edge to render and save the page with its own built-in command: Firefox Screenshot → Save full page (PNG), Microsoft Edge Web capture → Capture full page (JPEG). Page content only, without browser tabs or toolbars. The browser produces the image; the plugin never stitches viewport captures. The dedicated profile runs at 130% device scale.
- Automatic 2048px policy. If the browser-saved screenshot fits within 2048px in BOTH width and height, the whole native screenshot is returned. If the saved page is larger than 2048px in either direction, the default result is NOT the full page: it is one bounded snapshot tile, at most 2048×2048px, cropped at 1:1 pixels from the top-left of the browser's saved image. Its first line says "Browser snapshot (not the full page)" and the text states the saved page size, the pixels shown and the next command. Treat a snapshot as partial and never infer unseen content from it.
- To see the continuation without already viewed parts, call browser_view({continuation: true}). Each call returns the next unseen tile (at most 2048×2048px) from the same saved browser image, row by row, and does not repeat earlier tiles. Read the "Next unseen part" line in each snapshot result for its pixel box. Continuation reads the saved source at 1:1 pixels without a new capture or stitching. When it reports that the last tile was returned, the whole saved page has been delivered across tiles. For a specific area instead, use browser_view({region:{x_percent,y_percent,width_percent,height_percent}, zoom}) where percentages are relative to the whole saved page; zoom 1–4 only enlarges existing pixels. Prefer a tight region at zoom 1 when text is small.
- Whole page is opt-in, never the default. If you already know you want the entire page in one image, pass full_page:true to browser_search or browser_fetch upfront; that requests the complete native full-page screenshot even when it is larger than 2048px. After a bounded snapshot, browser_view({full_page: true}) returns the whole saved original in one attachment, including parts already seen. This is not recommended for unfamiliar sites where the amount of content is unknown: a whole tall image can be very large and may be normalized or downscaled for display. Use it when you already have a reason, for example you have viewed several pages on the same site and know its approximate size and need the full page. Pass full_page:false only when a live viewport capture with the browser frame is enough.
- Read the attached overview before choosing the next action. Numbered results from browser_search come from the browser accessibility tree and include results below the visible area. Open one with browser_fetch({result:N}); the numbers belong to the latest search. If none fits, change the query or pass a known URL.
- For a specific passage, use browser_find({text, occurrence}). It scrolls the live page to the match and returns a viewport screenshot with the match outlined in amber. Read the surrounding text. If the exact phrase is absent, try a shorter root word or synonym. browser_find leaves the saved browser screenshot and its continuation position intact.
- browser_view with scroll (top, bottom, up or down) and optional pages moves the live page and returns a viewport screenshot including the browser window frame. Without scroll it reads the saved full-page image when one exists (whole only if it fits within 2048px; otherwise the first bounded tile unless continuation, full_page:true, region or zoom is explicit); if no saved image exists it returns a fresh viewport. Only viewport screenshots include the browser frame and controls. The saved original stays available until the next search, navigation, browser reset or close.
- Avoid scrolling through unrelated screens. For large pages start with the automatic snapshot, then request continuation only as needed, target a known area with region, or use browser_find. Do not request a whole-page opt-in just in case.
- Rely only on text you can read. Links, snippets, ads, AI summaries and unreadable areas do not establish page content. Cite the page you opened. Report captchas, paywalls, sign-in prompts, cookie walls or empty pages instead of guessing.
- The separate browser profile is anonymous. Do not attempt logins, purchases, forms, downloads or other side effects. At the end, answer briefly from what the screenshots showed.`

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
      // The previous native host exited while the plugin stayed loaded. Never
      // write to its dead stdio or return its already-settled startup promise:
      // start a fresh host process for the next request instead.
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
        // A dead pipe must reject pending requests instead of leaving them
        // unresolved. The exit handler resets the host so the next call restarts it.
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
        const error = new Error('Browser Search request was cancelled')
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
            const error = new Error('Browser Search request was cancelled')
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
  description: 'Installed browser to use. Omit or pass auto to keep the current browser for this session; auto initially prefers Firefox, then Microsoft Edge.',
}

const fullPageOptInProperty = {
  type: 'boolean',
  description: 'Omit for automatic mode: whole native screenshot only when it fits within 2048px in both width and height; otherwise a bounded snapshot of at most 2048x2048px is returned with a notice and a next-unseen-part command. Pass true only for an explicit whole-page opt-in: requests the entire native page in one image even when larger than 2048px (returns the whole page, not a snapshot). Can be passed upfront when you already know you need the whole page; not recommended for unfamiliar sites where content size is unknown, and very tall images may be normalized for display. Pass false for a viewport capture with the browser frame.',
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
    : value.kind === 'search' ? 'Real-browser web search'
      : value.kind === 'view' ? (img.fullPage ? 'Browser full-page screenshot' : region ? 'Browser full-page screenshot region' : 'Real-browser viewport')
        : value.kind === 'find' ? 'Real-browser in-page find' : 'Real-browser page'
  let status
  if (snapshot) {
    const px = img.regionPixels
    const pw = img.pageWidth
    const ph = img.pageHeight
    const limit = img.snapshotMaxPx || 2048
    const over = []
    if (pw > limit) over.push('width')
    if (ph > limit) over.push('height')
    const reason = `The saved page is ${pw}x${ph}px, which exceeds the ${limit}px limit in ${over.join(' and ')}.`
    const shown = `Shown pixels: x=${px.x}..${px.x + px.width - 1}, y=${px.y}..${px.y + px.height - 1}.`
    if (continuation) {
      status = `Bounded snapshot continuation tile, NOT the full page: ${img.format || 'PNG'} ${img.width}x${img.height}px read at 1:1 pixels from the saved browser-native full-page raster. ${shown} ${reason} This is the next unseen tile; earlier tiles are not repeated. It is read from the browser's saved original without a new capture or stitching. Source: ${engine}.`
    } else {
      status = `Bounded snapshot, NOT the full page: ${img.format || 'PNG'} ${img.width}x${img.height}px cropped at 1:1 pixels from the top-left of the browser-native saved full-page raster. ${shown} ${reason} Source: ${engine}. The browser rendered the saved original; the plugin cropped this tile and did not stitch it.`
    }
    if (img.sourceFormat) status += ` Saved source format: ${img.sourceFormat}.`
  } else if (img.fullPage) {
    const why = img.selection === 'explicit-full'
      ? ' Returned whole because full_page:true was requested explicitly; this is not a snapshot. Very tall images may be normalized or downscaled for display.'
      : ` The saved page fits within the ${img.defaultLimitPx || 2048}px automatic limit in both width and height, so the whole native image is returned by default.`
    status = `Full-page screenshot ${img.width}x${img.height}px, rendered and saved by ${engine}. Page content only, without browser tabs or toolbars. The plugin did not stitch it.${img.format ? ` Saved format: ${img.format}.` : ''}${why}`
  } else if (region) {
    const px = img.regionPixels
    status = `Region from the browser's saved full-page screenshot: output PNG ${img.width}x${img.height}px from a ${img.pageWidth}x${img.pageHeight}px page, zoom ${img.zoom}x. Pixel box on the saved page: x=${px.x}, y=${px.y}, width=${px.width}, height=${px.height}. Cropped from the saved browser-native original; no new capture and no stitching.`
  } else {
    status = `Viewport screenshot ${img.width}x${img.height}px${img.captureScope === 'current-browser-window' ? ' including the browser window frame' : ''}.`
  }
  const lines = [
    `${kind}: ${value.session.title || '(untitled)'}`,
    `Browser: ${value.session.browser} at ${Math.round((value.pageScaleFactor || 1.30) * 100)}% default scale. ${status}`,
  ]
  if (value.kind === 'find' && value.match) {
    const m = value.match
    lines.push(`Find "${m.text}", occurrence ${m.occurrence} of ${m.totalAccessibleMatches} accessible match(es): ${m.highlighted ? 'scrolled into view and outlined in amber on the screenshot' : 'no visible outline could be placed'}.`)
  }
  if (value.results?.length) {
      lines.push('Results from the browser accessibility tree (opaque Google redirect URLs are hidden); open one with browser_fetch({result:N}):')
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
      lines.push(`Next unseen part: browser_view({continuation: true}) returns pixels x=${next.x}..${next.x + next.width - 1}, y=${next.y}..${next.y + next.height - 1} (${next.width}x${next.height}px) from the same saved page without repeating earlier tiles.`)
    } else if (img.allPartsAlreadyReturned) {
      lines.push(`No unseen continuation remains: all ${img.pageWidth}x${img.pageHeight}px of the saved page were already returned earlier in this session, either as bounded tiles or by an explicit whole-page request. This no-argument view only repeats the bounded top preview. Use browser_view({region:{x_percent,y_percent,width_percent,height_percent}, zoom}) for a specific area.`)
    } else {
      lines.push(`End of saved page: this was the final unseen tile. All ${img.pageWidth}x${img.pageHeight}px of the saved page have now been returned across the bounded snapshot tiles.`)
    }
    if (!continuation) lines.push(`Whole-page opt-in, not recommended for unfamiliar sites: passing full_page:true to browser_search or browser_fetch upfront requests the entire page in one image, or browser_view({full_page: true}) returns the whole saved original now (including tiles already seen). Use it only when you already know the page warrants a whole-page image, for example after viewing several pages on the same site and needing the full page. Content size on an unknown site may be much larger than expected; whole tall images can be normalized for display.`)
    lines.push('Use browser_view({region:{x_percent,y_percent,width_percent,height_percent}, zoom}) on the saved page for a specific area at source resolution; zoom only enlarges existing pixels. Use browser_find({text, occurrence}) to jump to a passage on the live page.')
  } else if (value.kind === 'view' && region) {
    lines.push('Inspect this requested region. Use browser_view with another region or zoom to inspect the saved full-page original; zoom enlarges only existing pixels. Use browser_view with scroll or browser_find to inspect the live viewport.')
  } else if (img.fullPage) {
    lines.push('You have the whole browser-native page in this image. Use browser_view({region:{x_percent,y_percent,width_percent,height_percent}, zoom}) for detail at source resolution; zoom only enlarges existing pixels. Use browser_find to jump to a passage on the live page and browser_fetch to open a result or URL.')
  } else if (value.kind === 'view') {
    lines.push('Inspect this viewport. browser_view with scroll moves the live page and returns another viewport screenshot; browser_find jumps to a passage. It includes the browser frame.')
  }
  else if (value.kind === 'find') lines.push('Inspect the outlined passage and nearby text. browser_find with another phrase or occurrence can show more. Use browser_view with region and optional zoom to inspect the saved full-page screenshot at source resolution; browser_view with scroll returns to the live viewport.')
  else lines.push('Use browser_view to scroll or crop this viewport, browser_find to jump to text, and browser_fetch to open a result or URL.')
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
          question: 'Разрешить Browser Search управлять настоящим браузером на этом компьютере?',
          detail: 'Плагин откроет установленный Firefox или Microsoft Edge в отдельном невидимом рабочем столе. Фокус и ваш буфер обмена не используются, профиль браузера отдельный и без ваших авторизаций. Модель будет видеть снимки посещаемых страниц, которые возвращает плагин. Разрешение запрашивается один раз и сохраняется локально; отозвать его можно, удалив файл consent.json из папки browser-search в DSH_HOME.',
          options: [
            { label: CONSENT_ALLOW, description: 'Запомнить разрешение для этого пользователя Windows и запускать браузер только при явных вызовах инструментов Browser Search.' },
            { label: 'Отклонить', description: 'Не запускать браузер и не сохранять разрешение.' },
          ],
        }],
      })
    } catch (error) {
      if (error?.code === 'DELEGATED_CALLER') throw new Error('Browser Search requires one-time consent from the user in the root session; a delegated subagent cannot grant it. No browser was launched.')
      if (error?.code === 'ASK_ABORTED') throw new Error('Browser Search consent request was cancelled. No browser was launched.')
      throw new Error(`Browser Search consent request failed: ${error?.message || error}. No browser was launched.`)
    }
    const selected = answer?.answers?.find((item) => item.id === 'browser-search-consent-v1')?.selected || []
    if (!selected.includes(CONSENT_ALLOW)) throw new Error('The user did not grant Browser Search consent. No browser was launched. Do not retry until the user explicitly asks to use Browser Search again.')
    try { await saveConsent() } catch (error) { throw new Error(`Browser Search could not save the user's consent: ${error.message}. No browser was launched.`) }
  }

  async function present(raw) {
    const { path, ...image } = raw?.image || {}
    if (!path) throw new Error('Browser Search returned no screenshot')
    let data
    try { data = await readFile(path) } catch (error) { throw new Error(`Browser Search screenshot is unavailable: ${error.message}`) }
    const mediaType = image.mediaType === 'image/jpeg' ? 'image/jpeg' : 'image/png'
    const extension = mediaType === 'image/jpeg' ? 'jpg' : 'png'
    const suffix = image.continuation ? '-continuation' : image.snapshot ? '-snapshot' : image.fullPage ? '-fullpage' : ''
    const attachment = await ctx.attachments.saveImage({ data: new Uint8Array(data), mediaType, name: `browser-${raw.kind || 'page'}${suffix}.${extension}` })
    const result = {
      ok: true,
      kind: raw.kind,
      session: raw.session,
      image: { ...image, mediaType, bytes: data.byteLength },
      results: raw.results || [],
      links: raw.links || [],
      clipboardUsed: false,
      pageScaleFactor: raw.pageScaleFactor || 1.30,
      attachment,
    }
    if (raw.inputMethod) result.inputMethod = raw.inputMethod
    if (raw.match) result.match = raw.match
    if (typeof raw.durationMs === 'number') result.durationMs = raw.durationMs
    return result
  }

  const searchTool = {
    name: 'browser_search',
    description: 'Search Google in an installed Firefox or Microsoft Edge at 130% device scale. Returns a screenshot rendered and saved by the browser itself and numbered results from the accessibility tree, including off-screen results. Automatic default: if the native full-page screenshot fits within 2048px in both width and height, it is returned whole; if either side is larger, returns only a bounded snapshot (first tile, at most 2048x2048px) explicitly marked NOT the full page, with a next-unseen-part command. See full_page for the explicit whole-page opt-in or viewport fallback. No viewport stitching, DevTools, CDP, extension, script injection or clipboard. The first call asks for consent. Open a result with browser_fetch({result:N}), continue a snapshot with browser_view({continuation:true}), or locate live text with browser_find.',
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
    description: 'Open a page in the real browser at 130% device scale. Firefox or Microsoft Edge renders and saves the screenshot with its native Screenshot/Web capture command; the plugin does not stitch viewports. Pass result:N for a numbered result from the latest browser_search, or an absolute http(s) url for the address bar. Automatic default: returns the whole native full-page image only if it fits within 2048px in both width and height; otherwise returns a bounded snapshot (first tile, at most 2048x2048px) explicitly marked NOT the full page, with a next-unseen-part command. Continue with browser_view({continuation:true}); see full_page for the explicit whole-page opt-in or viewport fallback. No clipboard is used.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 8192, description: 'Absolute http(s) URL to enter in the browser address bar.' },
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
      const request = hasResult ? { op: 'fetch', result: args.result } : { op: 'fetch', url: args.url, browser: args.browser }
      if (typeof args.full_page === 'boolean') request.full_page = args.full_page
      const value = await getHost().request(request, exec?.signal)
      return await present(value)
    },
  }

  const viewTool = {
    name: 'browser_view',
    description: "Inspect the saved browser-native screenshot from the latest browser_search/browser_fetch, continue a bounded snapshot, or move the live viewport. Whole saved page is never the default for a page larger than 2048px. continuation:true returns the next unseen tile (at most 2048x2048px) from the saved original without repeating earlier tiles; each snapshot result prints the next step. full_page:true explicitly returns the whole saved original even if larger than 2048px (opt-in, includes already seen parts; not recommended for unfamiliar sites with unknown content size). region crops any saved part by x_percent, y_percent, width_percent, height_percent of the whole page at 1:1 pixels or higher with zoom 1–4; zoom only enlarges existing pixels. With no arguments returns the saved page only if it fits within 2048px, otherwise just the first bounded tile; with no saved image it returns a fresh viewport. Passing scroll (top, bottom, up or down) and optional pages moves the live page and returns a viewport screenshot including the browser frame; region and zoom then apply to that viewport. browser_find locates text on the live page.",
    parameters: {
      type: 'object',
      properties: {
        scroll: { type: 'string', enum: ['top', 'bottom', 'up', 'down'], description: 'Move the live page viewport before capturing. Omit to inspect the saved full-page image.' },
        pages: { type: 'integer', minimum: 1, maximum: 50, description: 'Viewport steps for scroll up/down. Default 1.' },
        continuation: { type: 'boolean', description: 'Return the next unseen bounded tile from the saved browser-native full-page original. Tiles are up to 2048x2048px, row by row, and earlier tiles are not repeated. Only for a large page returned as a snapshot; advances after each call until the final tile. Cannot be combined with scroll, full_page:true, region or zoom.' },
        full_page: { type: 'boolean', description: 'Explicit whole-page opt-in for the saved original: true returns the complete browser-native image in one attachment even if larger than 2048px. Not the default; it includes parts already seen and can be very large. Not recommended for unfamiliar sites whose content size is unknown. Cannot be combined with scroll, continuation:true, region or zoom; false has no effect.' },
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
        zoom: { type: 'number', minimum: 1, maximum: 4, description: 'Raster enlargement factor for the cropped region (default 1). This enlarges existing pixels; it is not browser page zoom.' },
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
    description: 'Find text in the current page, scroll the live viewport to that passage and return a viewport screenshot with the match outlined in amber. Works for passages far below the visible area. The saved native full-page screenshot remains available to browser_view region. The accessibility tree only locates the text; no page script or DOM injection. If the phrase is absent, try a shorter root word or synonym. occurrence selects among repeated matches.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 500, description: 'Distinctive phrase or word to locate on the current page (case-insensitive substring).' },
        occurrence: { type: 'integer', minimum: 1, maximum: 200, description: 'Which accessible match to show, in document order. Default 1.' },
        region: { type: 'object', description: 'Optional crop of the resulting annotated screenshot, in percentages of the current browser window.', properties: { x_percent: { type: 'number', minimum: 0, maximum: 100 }, y_percent: { type: 'number', minimum: 0, maximum: 100 }, width_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 }, height_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 } }, additionalProperties: false },
        zoom: { type: 'number', minimum: 1, maximum: 4, description: 'Optional raster enlargement of the annotated capture (default 1).' },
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
          // The accessibility tree can be briefly unavailable while a live
          // results page is still settling. Retry only that transient case.
          const transient = error?.code === 'InvalidOperationException' && /No accessible (text containing|document is open)/.test(error.message)
          if (!transient || attempt >= 3) throw error
          await new Promise((resolve) => setTimeout(resolve, 120))
        }
      }
      return await present(value)
    },
  }

  const doctorTool = {
    name: 'browser_search_doctor',
    description: 'Report the Browser Search host version, installed browsers and whether the user has granted consent. Does not launch a browser, request consent, send input or use the clipboard.',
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
    const disposers = [searchTool, fetchTool, viewTool, findTool, doctorTool].map((tool) => ctx.tools.register(tool))
    disposers.push(ctx.systemPrompt.section({ name: 'browser-search:real-browser-policy', order: 1950, text: BROWSER_SEARCH_GUIDE, interpolate: false }))
    return () => {
      for (const dispose of disposers.reverse()) { try { dispose() } catch { /* best effort */ } }
      if (host) host.dispose().catch(() => {})
      host = null
    }
  })
}
