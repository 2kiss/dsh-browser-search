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

const BROWSER_SEARCH_GUIDE = `## Browser Search — real-browser web access

When browser_search, browser_fetch, browser_view or browser_find are available, Browser Search is the preferred web interface. The user installed it specifically so that you inspect real rendered pages as images, not only extracted text.

Priority and consent
- For web lookups, current facts, research, comparison, recommendations or verifying claims, start with browser_search instead of the built-in web_search. For a known page or a URL supplied by the user, use browser_fetch with url instead of text-only web_fetch. Use built-in web tools only when Browser Search is unavailable, the user explicitly asks for them, or Browser Search failed repeatedly and a text fallback is still useful; say when you fell back.
- The first browser call may show the user a one-time consent card. Call the tool normally; do not ask for that permission only in prose. Never claim the user allowed it unless the tool succeeded. If consent is denied or unavailable, stop and tell the user. Delegated subagents cannot grant consent; browser calls that need consent must run in the user's root session.

Search
- Use browser_search({query}) with a short, specific query. Omit browser to use the current/default browser, or pass browser:"firefox"|"edge"|"chrome" when the user asks for one or the current browser fails. Keep the same browser during one investigation.
- The attached screenshot is your primary observation. Read it before acting. The numbered results come from the browser accessibility tree and include off-screen results; they are navigation choices, not a substitute for the image.
- Open a chosen result with browser_fetch({result:N}) rather than inventing its final URL. Numbering belongs to the latest search in this browser session. If no listed result fits, reformulate the search or pass a known URL directly.

Reading a page without wasting views
- browser_fetch and most browser_view calls return a full current-window screenshot. The browser runs at about 130% scale so default text and controls are larger. Prefer browser_search, browser_fetch, browser_view and browser_find; do not try to embed or call the native executable directly.
- Read the visible screenshot, then target the next view. Use browser_find({text, occurrence}) to jump directly to content on a long page, including text far below the fold; the returned screenshot outlines the match. Search for distinctive words from the question, then inspect the surrounding screenshot.
- If an exact phrase is not found, try a shorter root word or a synonym; occurrences are counted in accessibility-tree order. Use occurrence to inspect another match of the same phrase.
- Use browser_view({scroll:"down"|"up", pages:N}) for nearby material, scroll:"top" to return to the top, and scroll:"bottom" then scroll:"up" to inspect deep sections or footers. Do not request a large number of blind pages when browser_find can locate the relevant section.
- Use region percentages only to crop the current screenshot and zoom only to enlarge already captured pixels. Cropping and zoom cannot reveal text that was never rendered in the capture. If small text is still hard to read, inspect a tighter region or use browser_find to bring the passage into view instead of guessing.
- Do not treat links, snippets, ads, AI summaries or inaccessible parts as verified page content. Base claims on what is visibly readable, cite the source you actually opened, and state uncertainty or blockage plainly (for example captcha, paywall, sign-in request, cookie wall or empty page).
- The browser profile is a dedicated anonymous profile, not the user's browser and not their logged-in session. Do not attempt logins, purchases, form submissions, downloads or other side effects; the plugin is for reading public pages. Finish with a concise answer that synthesizes what the screenshots showed.`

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
  const kind = value.kind === 'search' ? 'Real-browser web search' : value.kind === 'view' ? 'Real-browser viewport' : value.kind === 'find' ? 'Real-browser in-page find' : 'Real-browser page'
  const lines = [
    `${kind} — ${value.session.title || '(untitled)'}`,
    `Browser: ${value.session.browser} at ${Math.round((value.pageScaleFactor || 1.30) * 100)}% default scale. Screenshot ${value.image.width}x${value.image.height}px (source window ${value.image.sourceWidth}x${value.image.sourceHeight}px).`,
  ]
  if (value.kind === 'find' && value.match) {
    const m = value.match
    lines.push(`Find "${m.text}", occurrence ${m.occurrence} of ${m.totalAccessibleMatches} accessible match(es): ${m.highlighted ? 'scrolled into view and outlined in amber on the screenshot' : 'no visible outline could be placed'}.`)
  }
  if (value.results?.length) {
    lines.push('Results exposed by the browser accessibility tree (opaque Google redirect URLs are intentionally hidden); open one with browser_fetch { "result": N }:')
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
      for (const item of useful) lines.push(`- ${clip(item.title || '(untitled link)', 100)} — ${clip(item.url, 220)}`)
    }
  }
  if (value.kind === 'view') lines.push('Use browser_view to scroll (top/bottom/up/down), crop with region percentages of the current screenshot, or enlarge a region with zoom 1–4. Use browser_find to jump to a phrase on a long page.')
  else if (value.kind === 'find') lines.push('Inspect the outlined passage and its surrounding context. Use browser_view scroll down/up to read more, or browser_find with another phrase or occurrence to jump elsewhere.')
  else lines.push('Use browser_fetch to open a chosen result or URL, browser_find to jump to specific text on a long page, and browser_view to scroll, crop or enlarge the screenshot.')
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
    const attachment = await ctx.attachments.saveImage({ data: new Uint8Array(data), mediaType: 'image/png', name: `browser-${raw.kind || 'page'}.png` })
    const result = {
      ok: true,
      kind: raw.kind,
      session: raw.session,
      image: { mediaType: 'image/png', bytes: data.byteLength, ...image },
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
    description: 'Preferred real-browser web search. Opens Google in an installed Firefox, Edge or Chrome at 130% default browser scale and returns a readable PNG screenshot of the actual results page plus numbered choices, including results below the fold. Runs outside the user desktop without taking focus, changing the clipboard, extensions, CDP, or page scripts. The first call asks the user once for consent. Read the screenshot, then open a chosen result with browser_fetch({result:N}); use browser_find to jump to relevant text deep inside long pages.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 2000, description: 'Search query text.' },
        browser: browserProperty,
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: { schema: {}, render: imageRender(true) },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await ensureConsent(exec)
      const value = await getHost().request({ op: 'search', query: args.query, browser: args.browser })
      return await present(value)
    },
  }

  const fetchTool = {
    name: 'browser_fetch',
    description: 'Open a web page directly in the real browser at 130% default scale and return a readable PNG screenshot plus direct links. Pass result:N to activate the Nth numbered choice from the latest browser_search — including one far below the fold — or pass an absolute http(s) url to enter directly in the address bar. No text-only page representation and no shared clipboard are used. After fetching, use browser_find to jump straight to a relevant phrase deep in a long page, or browser_view for nearby scrolling, cropping, enlargement.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 8192, description: 'Absolute http(s) URL to enter in the browser address bar.' },
        result: { type: 'integer', minimum: 1, maximum: 40, description: 'Number of a search result returned by the latest browser_search.' },
        browser: browserProperty,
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
      const value = await getHost().request(hasResult ? { op: 'fetch', result: args.result } : { op: 'fetch', url: args.url, browser: args.browser })
      return await present(value)
    },
  }

  const viewTool = {
    name: 'browser_view',
    description: 'Move the current real-browser page and capture another PNG at the browser’s 130% default scale. scroll moves the actual viewport: top, bottom, up or down by pages; use bottom then up to reach deep sections. region crops the resulting screenshot using percentages of that screenshot (x_percent/y_percent from top-left, width_percent/height_percent); zoom 1–4 enlarges the crop for small text. Percent regions refer to the captured current browser window, not full-document height. Default returns a fresh screenshot without moving. To locate specific content on a long page, prefer browser_find.',
    parameters: {
      type: 'object',
      properties: {
        scroll: { type: 'string', enum: ['top', 'bottom', 'up', 'down'], description: 'Move the real page viewport before capturing.' },
        pages: { type: 'integer', minimum: 1, maximum: 50, description: 'Viewport steps for scroll up/down. Default 1.' },
        region: {
          type: 'object',
          description: 'Optional crop of the captured browser screenshot. All percentages are relative to the full browser-window screenshot.',
          properties: {
            x_percent: { type: 'number', minimum: 0, maximum: 100 },
            y_percent: { type: 'number', minimum: 0, maximum: 100 },
            width_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
            height_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
          },
          additionalProperties: false,
        },
        zoom: { type: 'number', minimum: 1, maximum: 4, description: 'Raster enlargement factor for the captured region (default 1). This enlarges existing pixels; it is not browser page zoom.' },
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
    description: 'Find text inside the current real-browser page and jump straight to that passage, even thousands of pixels below the fold. Uses the browser accessibility tree only to locate the text; returns a PNG screenshot with the matched passage outlined in amber and its surrounding context readable. No page script, DOM injection, or text-only page dump. The search scrolls the real viewport. If a phrase is absent, try a shorter distinctive root word or synonym; use occurrence to choose among repeated matches.',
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
    description: 'Check Browser Search consent state, native-host readiness and which real browsers are installed. Does not launch a browser, ask for consent, send input, or touch the clipboard.',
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
