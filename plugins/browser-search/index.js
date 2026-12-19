// Browser Search — DSH Host plugin.
// Drives a real installed Firefox, Edge or Chrome on a private non-displayed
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
    if (/^(ELECTRON_|MOZ_HEADLESS|MOZ_CRASHREPORTER|CHROME_HEADLESS|NODE_OPTIONS$)/i.test(key)) delete env[key]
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
- Give browser_search({query}) a short, specific query. Omit browser to keep the current default, or pass browser:"firefox"|"edge"|"chrome" when requested, or when the current browser fails. Keep one browser for the task unless it stops working.
- browser_search and browser_fetch return a full-page screenshot of the page content, without browser tabs or toolbars. Firefox renders and saves it with its built-in Screenshot command (Save full page) as PNG. Microsoft Edge renders and saves it with its built-in Web capture (Capture full page) as JPEG. The plugin does not stitch viewport captures. The dedicated browser profile runs at 130% device scale. Pass full_page:false only when a viewport capture is enough, or when using Chrome, which has no supported native full-page command here.
- Read the attached overview before choosing the next action. Numbered results from browser_search come from the browser accessibility tree and include results below the visible area. Open one with browser_fetch({result:N}); the numbers belong to the latest search. If none fits, change the query or pass a known URL.
- A full-page image can be tall and is normalized for display. Use browser_view with region {x_percent, y_percent, width_percent, height_percent} relative to the whole saved page, and optional zoom from 1 to 4, to inspect a section at source resolution. Example: {x_percent:0, y_percent:40, width_percent:100, height_percent:15}. browser_view crops the browser's saved full-page image; it does not recapture the page. Zoom only enlarges existing pixels. Prefer a tight region at zoom 1 when the text is small. The saved full-page image stays available until the next search, navigation or browser reset.
- For a specific passage, use browser_find({text, occurrence}). It scrolls the live page to the match and returns a viewport screenshot with the match outlined in amber. Read the surrounding text. If the exact phrase is absent, try a shorter root word or synonym. browser_find leaves the saved full-page image intact.
- browser_view with scroll (top, bottom, up or down) and optional pages moves the live page and returns a viewport screenshot including the browser window frame. Without scroll, browser_view returns a region of the saved full-page image when one exists, otherwise a fresh viewport screenshot. Only viewport screenshots include browser chrome.
- Avoid scrolling through many unrelated screens. Inspect the full-page overview first, then request regions or use browser_find.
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

  start() {
    if (this.ready) return this.ready
    this.ready = new Promise((resolve, reject) => {
      let settled = false
      const fail = (error) => {
        if (settled) return
        settled = true
        reject(error)
        for (const p of this.pending.values()) p.reject(error)
        this.pending.clear()
      }
      try {
        this.dataDir = mkdtempSync(join(tmpdir(), 'dsh-browser-search-'))
        this.child = spawn(hostExecutable, ['--data', this.dataDir], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: cleanHostEnvironment(),
        })
      } catch (error) {
        fail(error)
        return
      }
      this.child.on('error', (error) => fail(new Error(`Browser Search native host could not start: ${error.message}`)))
      this.child.on('exit', (code, signal) => {
        const detail = this.stderr.trim().split(/\r?\n/).slice(-3).join(' ')
        fail(new Error(`Browser Search native host exited (${code ?? signal ?? 'unknown'})${detail ? `: ${detail}` : ''}`))
      })
      this.child.stderr.setEncoding('utf8')
      this.child.stderr.on('data', (chunk) => {
        this.stderr = (this.stderr + chunk).slice(-6000)
      })
      this.child.stdout.setEncoding('utf8')
      this.child.stdout.on('data', (chunk) => {
        this.buffer += chunk
        let index
        while ((index = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, index).trim()
          this.buffer = this.buffer.slice(index + 1)
          if (!line) continue
          let message
          try { message = JSON.parse(line) } catch { continue }
          if (message.ready) {
            if (!settled) { settled = true; resolve(message) }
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

  request(payload) {
    const run = async () => {
      if (this.closed) throw new Error('Browser Search host is closed')
      await this.start()
      const id = String(++this.seq)
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        try {
          this.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
        } catch (error) {
          this.pending.delete(id)
          reject(error)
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
    if (child && child.exitCode === null) {
      try { child.stdin.write(JSON.stringify({ id: String(++this.seq), op: 'quit' }) + '\n'); child.stdin.end() } catch { /* already gone */ }
      await new Promise((resolve) => {
        const timer = setTimeout(() => { try { child.kill() } catch { /* already gone */ } resolve() }, 3500)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    if (this.dataDir) { try { await rm(this.dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }) } catch { /* browser may still release a lock briefly */ } }
  }
}

const browserProperty = {
  type: 'string',
  enum: ['auto', 'firefox', 'edge', 'chrome'],
  description: 'Installed browser family to use. Omit or pass auto to keep the current browser for this session; auto initially prefers Firefox, then Chrome, then Edge.',
}

function clip(text, max) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function resultSummary(value) {
  const img = value.image
  const region = img.captureScope === 'full-page-content' && !img.fullPage
  const engine = img.captureEngine === 'firefox-built-in-screenshot'
    ? "Firefox's built-in Screenshot command (Save full page)"
    : img.captureEngine === 'edge-web-capture'
      ? "Microsoft Edge's built-in Web capture (Capture full page)"
      : img.captureEngine || 'the browser'
  const kind = value.kind === 'search' ? 'Real-browser web search'
    : value.kind === 'view' ? (img.fullPage ? 'Browser full-page screenshot' : region ? 'Browser full-page screenshot region' : 'Real-browser viewport')
      : value.kind === 'find' ? 'Real-browser in-page find' : 'Real-browser page'
  let status
  if (img.fullPage) {
    status = `Full-page screenshot ${img.width}x${img.height}px, rendered and saved by ${engine}. Page content only, without browser tabs or toolbars. The plugin did not stitch it.${img.format ? ` Saved format: ${img.format}.` : ''}`
  } else if (region) {
    const px = img.regionPixels
    status = `Region from the browser's saved full-page screenshot: output ${img.width}x${img.height}px from a ${img.pageWidth}x${img.pageHeight}px page, zoom ${img.zoom}x. Pixel box on the saved page: x=${px.x}, y=${px.y}, width=${px.width}, height=${px.height}.`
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
  if (value.kind === 'view' && region) lines.push('Inspect this region. Use browser_view with another region to inspect a different part of the saved full page; zoom enlarges only existing pixels. Use browser_view with scroll or browser_find to inspect the live viewport.')
  else if (value.kind === 'view') lines.push('Inspect this viewport. browser_view with scroll moves the live page and returns another viewport screenshot; browser_find jumps to a passage. It includes the browser frame.')
  else if (value.kind === 'find') lines.push('Inspect the outlined passage and nearby text. browser_find with another phrase or occurrence can show more. Use browser_view with region and optional zoom to inspect the saved full-page screenshot at source resolution; browser_view with scroll returns to the live viewport.')
  else if (img.fullPage) lines.push('Read the full-page overview, then use browser_view with region percentages for detail at source resolution, or zoom to enlarge a region. Use browser_find to jump to a passage on the live page and browser_fetch to open a result or URL.')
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
          detail: 'Плагин откроет установленный Firefox, Edge или Chrome в отдельном невидимом рабочем столе. Фокус и ваш буфер обмена не используются, профиль браузера отдельный и без ваших авторизаций. Модель будет видеть скриншоты посещаемых страниц. Разрешение запрашивается один раз и сохраняется локально; отозвать его можно, удалив файл consent.json из папки browser-search в DSH_HOME.',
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
    const suffix = image.fullPage ? '-fullpage' : ''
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
    return result
  }

  const searchTool = {
    name: 'browser_search',
    description: "Search Google in an installed Firefox or Edge (or Chrome for viewport captures) at 130% device scale. Returns a genuine full-page screenshot rendered and saved by the browser itself, plus a numbered list of results from the accessibility tree, including off-screen results. Firefox uses its built-in Screenshot command (PNG); Edge uses its built-in Web capture (JPEG). No viewport stitching, DevTools, CDP, extension, script injection or clipboard. The first call asks the user for consent. Inspect parts with browser_view region or zoom, open a result with browser_fetch({result:N}), or locate text with browser_find.",
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 2000, description: 'Search query text.' },
        browser: browserProperty,
        full_page: { type: 'boolean', default: true, description: 'Return the browser-native full-page screenshot (default true). Pass false for a viewport capture; required for Chrome.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: { schema: {}, render: imageRender(true) },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      const value = await getHost().request({ op: 'search', query: args.query, browser: args.browser, full_page: args.full_page !== false })
      return await present(value)
    },
  }

  const fetchTool = {
    name: 'browser_fetch',
    description: 'Open a page in the real browser at 130% device scale and return a full-page screenshot of its content without tabs or toolbars. Pass result:N for a numbered result from the latest browser_search, or an absolute http(s) url for the address bar. Firefox produces PNG with its built-in Screenshot command; Edge produces JPEG with its built-in Web capture. The browser renders the complete image; the plugin does not stitch viewports. Use browser_view region or zoom to inspect the saved full-page image, browser_find to locate live text, or full_page:false for a viewport capture. No clipboard is used.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 8192, description: 'Absolute http(s) URL to enter in the browser address bar.' },
        result: { type: 'integer', minimum: 1, maximum: 40, description: 'Number of a search result returned by the latest browser_search.' },
        browser: browserProperty,
        full_page: { type: 'boolean', default: true, description: 'Return the browser-native full-page screenshot (default true). Pass false for a viewport capture; required for Chrome.' },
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
      const value = await getHost().request(hasResult ? { op: 'fetch', result: args.result, full_page: args.full_page !== false } : { op: 'fetch', url: args.url, browser: args.browser, full_page: args.full_page !== false })
      return await present(value)
    },
  }

  const viewTool = {
    name: 'browser_view',
    description: "Inspect the browser's saved full-page screenshot or move the live viewport. Without scroll, region crops the saved full-page image (from the latest browser_search/browser_fetch), or the current viewport if no full-page image exists. Region uses x_percent, y_percent, width_percent and height_percent of that whole image. zoom from 1 to 4 enlarges pixels in the crop. With no arguments returns the whole saved full-page image, or a fresh viewport capture if none is stored. Passing scroll (top, bottom, up or down) and optional pages moves the live page and returns a viewport screenshot including the browser frame; region and zoom then apply to that viewport. browser_find locates text on the live page.",
    parameters: {
      type: 'object',
      properties: {
        scroll: { type: 'string', enum: ['top', 'bottom', 'up', 'down'], description: 'Move the live page viewport before capturing. Omit to inspect the saved full-page image.' },
        pages: { type: 'integer', minimum: 1, maximum: 50, description: 'Viewport steps for scroll up/down. Default 1.' },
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
      const value = await getHost().request({ op: 'view', ...args })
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
      const value = await getHost().request({ op: 'find', ...args })
      return await present(value)
    },
  }

  const doctorTool = {
    name: 'browser_search_doctor',
    description: 'Report the Browser Search host version, installed browsers and whether the user has granted consent. Does not launch a browser, request consent, send input or use the clipboard.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: {}, render: doctorRender },
    isConcurrencySafe: () => true,
    async execute() {
      if (process.platform !== 'win32') return { ok: false, code: 'PLATFORM_NOT_READY', platform: process.platform, transport: { ready: false } }
      const result = await getHost().request({ op: 'ping' })
      result.hostEnvironmentFiltered = Object.keys(process.env).filter((key) => /^(ELECTRON_|MOZ_HEADLESS|MOZ_CRASHREPORTER|CHROME_HEADLESS|NODE_OPTIONS$)/i.test(key))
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
