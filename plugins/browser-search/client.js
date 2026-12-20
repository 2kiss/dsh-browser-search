// DSH client view for Browser Search. Each tool call is a collapsible row with
// the query, URL or search text as its summary. Expanding a finished call shows
// the screenshot the model received and a short caption; clicking it opens a
// lightbox.
window.__ModuleLoader__.load({
  id: '@local/dsh-browser-search',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const { Fragment, useState, useEffect, useCallback, useRef } = React
    const h = React.createElement
    const NS = 'browserSearch'

    const messages = {
      en: {
        'kind.search': 'Web search',
        'kind.fetch': 'Open page',
        'kind.view': 'Page screenshot',
        'kind.find': 'Find on page',
        'kind.tabs': 'Browser tabs',
        'state.preparing': 'Preparing',
        'state.running': 'Running',
        'state.error': 'Failed',
        'state.stopped': 'Stopped',
        'summary.opening': 'Opening browser…',
        'summary.savedShot': 'Saved screenshot',
        'summary.nextTile': 'Next unseen tile',
        'summary.finalTile': 'Final unseen tile',
        'summary.repeatedPreview': 'Repeated top preview',
        'summary.wholeSaved': 'Whole saved page',
        'summary.fragment': 'Region {width} × {height}',
        'summary.region': 'Region of the saved page',
        'summary.zoom': 'Zoom {zoom}×',
        'summary.result': 'Result {number}',
        'summary.scroll.top': 'To the top of the page',
        'summary.scroll.bottom': 'To the bottom of the page',
        'summary.scroll.up': 'Scroll up',
        'summary.scroll.down': 'Scroll down',
        'summary.tabs.list': 'List tabs',
        'summary.tabs.select': 'Select tab {id}',
        'summary.tabs.close': 'Close tab {id}',
        'badge.partial': 'Not the full page',
        'badge.nextTile': 'Next unseen tile · not the full page',
        'badge.finalTile': 'Final unseen tile · not the full page',
        'badge.whole': 'Whole page',
        'badge.region': 'Region of the saved page',
        'badge.live': 'Live viewport',
        'badge.find': 'Live page',
        'detail.showsY': 'Shows y={from}–{to} of {height} px.',
        'detail.showsX': 'Shows x={from}–{to} of {width} px.',
        'detail.showsXY': 'Shows x={xFrom}–{xTo}, y={yFrom}–{yTo} of a {width} × {height} px page.',
        'detail.allReturned': 'The other parts were already shown.',
        'detail.region': 'Page {width} × {height} px',
        'detail.regionGeneric': 'Crop from the saved full-page screenshot',
        'detail.zoom': 'zoom {zoom}×',
        'detail.findHighlighted': 'Occurrence {occurrence} of {total} · outlined on the live page.',
        'detail.findPlain': 'Occurrence {occurrence} of {total} · no visible outline was drawn.',
        'detail.withFrame': 'Includes the browser window frame.',
        'results': 'Results: {count}',
        'open': 'Open screenshot in viewer',
        'loading': 'Loading screenshot…',
        'unavailable': 'Screenshot could not be loaded',
        'retry': 'Try again',
        'dialog': 'Screenshot received by the model',
        'close': 'Close screenshot viewer',
        'firefox': 'Firefox',
        'edge': 'Edge',
        'output': 'Output',
        'failedMessage': 'Browser Search call failed',
      },
      ru: {
        'kind.search': 'Поиск в интернете',
        'kind.fetch': 'Открыть страницу',
        'kind.view': 'Снимок страницы',
        'kind.find': 'Поиск на странице',
        'kind.tabs': 'Вкладки браузера',
        'state.preparing': 'Подготовка',
        'state.running': 'Выполняется',
        'state.error': 'Ошибка',
        'state.stopped': 'Остановлено',
        'summary.opening': 'Открываю браузер…',
        'summary.savedShot': 'Сохранённый снимок',
        'summary.nextTile': 'Следующий фрагмент',
        'summary.finalTile': 'Последний фрагмент',
        'summary.repeatedPreview': 'Повтор верхнего фрагмента',
        'summary.wholeSaved': 'Вся сохранённая страница',
        'summary.fragment': 'Область {width} × {height}',
        'summary.region': 'Область сохранённой страницы',
        'summary.zoom': 'Масштаб {zoom}×',
        'summary.result': 'Результат {number}',
        'summary.scroll.top': 'К началу страницы',
        'summary.scroll.bottom': 'В конец страницы',
        'summary.scroll.up': 'Прокрутить вверх',
        'summary.scroll.down': 'Прокрутить вниз',
        'summary.tabs.list': 'Список вкладок',
        'summary.tabs.select': 'Выбрать вкладку {id}',
        'summary.tabs.close': 'Закрыть вкладку {id}',
        'badge.partial': 'Не вся страница',
        'badge.nextTile': 'Следующий фрагмент · не вся страница',
        'badge.finalTile': 'Последний оставшийся фрагмент · не вся страница',
        'badge.whole': 'Вся страница',
        'badge.region': 'Область сохранённой страницы',
        'badge.live': 'Видимая область',
        'badge.find': 'Текущая страница',
        'detail.showsY': 'Показано y={from}–{to} из {height} px.',
        'detail.showsX': 'Показано x={from}–{to} из {width} px.',
        'detail.showsXY': 'Показано x={xFrom}–{xTo}, y={yFrom}–{yTo} страницы размером {width} × {height} px.',
        'detail.allReturned': 'Остальные фрагменты уже показывались.',
        'detail.region': 'Страница {width} × {height} px',
        'detail.regionGeneric': 'Область сохранённого полностраничного снимка',
        'detail.zoom': 'масштаб {zoom}×',
        'detail.findHighlighted': 'Совпадение {occurrence} из {total} · выделено на текущей странице.',
        'detail.findPlain': 'Совпадение {occurrence} из {total} · обводка не отображается.',
        'detail.withFrame': 'Включая рамку окна браузера.',
        'results': 'Результатов: {count}',
        'open': 'Открыть снимок в просмотрщике',
        'loading': 'Загрузка снимка…',
        'unavailable': 'Не удалось загрузить снимок',
        'retry': 'Повторить',
        'dialog': 'Снимок, полученный моделью',
        'close': 'Закрыть просмотр снимка',
        'firefox': 'Firefox',
        'edge': 'Edge',
        'output': 'Вывод',
        'failedMessage': 'Вызов Browser Search завершился ошибкой',
      },
    }

    const CSS = `
.bsr,.bsr *,.bsr *::before,.bsr *::after,.bsr-lb-root,.bsr-lb-root *{box-sizing:border-box}
.bsr{display:flex;flex-direction:column;width:100%;min-width:0;font-family:inherit}
.bsr-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.bsr-head{display:flex;align-items:center;min-width:0;width:100%}
.bsr-row{position:relative;display:flex;align-items:center;flex:1 1 auto;min-width:0;height:calc(24px + var(--dsh-content-font-delta,0px));overflow:hidden;color:var(--dsw-alias-label-tertiary);transition:color 100ms ease}
.bsr-row[data-expandable]{cursor:pointer}
.bsr-leading{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;width:calc(16px + var(--dsh-content-font-delta,0px));height:calc(16px + var(--dsh-content-font-delta,0px));margin-right:6px;color:inherit}
.bsr-leading svg{display:block;width:calc(14px + var(--dsh-content-font-delta,0px));height:calc(14px + var(--dsh-content-font-delta,0px))}
.bsr-icon-idle{display:inline-flex;opacity:1;transition:opacity 100ms ease}
.bsr-chevron-down{position:absolute;inset:0;margin:auto;opacity:0;transition:opacity 100ms ease}
.bsr-line{position:relative;display:inline-grid;width:max-content;max-width:100%;min-width:0;vertical-align:top}
.bsr-line-base{grid-area:1/1;display:flex;align-items:center;min-width:0;max-width:100%}
.bsr-title{flex:none;font-size:var(--dsh-content-font-size-secondary,13px);font-weight:400;line-height:calc(24px + var(--dsh-content-font-delta,0px));color:inherit}
.bsr-sep{flex:none;width:2px;height:2px;margin:0 8px;border-radius:1px;background:var(--dsw-alias-label-caption)}
.bsr-summary{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsh-content-font-size-secondary,13px);font-weight:400;line-height:calc(24px + var(--dsh-content-font-delta,0px));color:inherit}
.bsr-summary[data-tone='error']{color:var(--dsw-alias-state-error-primary)}
.bsr-summary[data-tone='stopped']{color:var(--dsw-alias-state-warn-label)}
.bsr-shine{position:absolute;inset:0;overflow:hidden;pointer-events:none;color:var(--dsw-alias-label-shimmer);-webkit-mask-image:linear-gradient(105deg,transparent 0%,black 40% 60%,transparent 100%);mask-image:linear-gradient(105deg,transparent 0%,black 40% 60%,transparent 100%);transform:translateX(-100%);animation:bsr-sweep 1.5s steps(48,end) .3s infinite}
.bsr-shine-inner{display:flex;align-items:center;width:100%;height:100%;transform:translateX(100%);animation:bsr-highlight 1.5s steps(48,end) .3s infinite}
.bsr-shine-inner *{color:inherit !important}
.bsr-shine-inner .bsr-sep{background:currentColor}
@keyframes bsr-sweep{0%{transform:translateX(-100%)}66.6667%,100%{transform:translateX(100%)}}
@keyframes bsr-highlight{0%{transform:translateX(100%)}66.6667%,100%{transform:translateX(-100%)}}
.bsr-row[aria-expanded='true']{color:var(--dsw-alias-label-tertiary)}
@media (hover:hover){
.bsr-row:hover{color:var(--dsw-alias-label-secondary)}
.bsr-row:hover .bsr-icon-idle{opacity:0}
.bsr-row:hover .bsr-chevron-down{opacity:1}
}
.bsr-row:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:var(--dsw-radius-xs,4px)}
.bsr-body{display:flex;flex-direction:column;align-items:flex-start;min-width:0;max-width:100%;margin:4px 0 4px 4px}
.bsr-figure{display:flex;flex-direction:column;align-items:flex-start;min-width:0;max-width:100%;margin:0}
.bsr-frame{display:grid;place-items:center;flex:0 0 auto;min-width:44px;min-height:44px;max-width:100%;padding:0;overflow:hidden;appearance:none;border:0.5px solid var(--dsw-alias-border-l2-darkmode-thin);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);cursor:zoom-in}
.bsr-frame[data-loading]{cursor:progress}
.bsr-frame:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.bsr-img{display:block;width:100%;height:100%;object-fit:cover;user-select:none}
.bsr-frame-state{padding:0 8px;font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary);text-align:center}
.bsr-caption{display:flex;flex-direction:column;gap:2px;min-width:0;max-width:100%;margin-top:6px}
.bsr-caption-line{display:flex;flex-wrap:wrap;align-items:center;gap:3px 10px;min-width:0;max-width:100%}
.bsr-facts{min-width:0;overflow-wrap:anywhere;font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.bsr-badge{display:inline-flex;align-items:center;gap:5px;min-width:0;font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-caption)}
.bsr-badge[data-tone='info']{color:var(--dsw-alias-state-business-primary)}
.bsr-badge[data-tone='warn']{color:var(--dsw-alias-state-warn-label)}
.bsr-badge-dot{display:inline-block;flex:none;width:5px;height:5px;border-radius:50%;corner-shape:round;background:currentColor}
.bsr-detail{min-width:0;overflow-wrap:anywhere;font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.bsr-load-alert{display:flex;min-width:0;max-width:100%}
.bsr-load-error{display:inline-flex;align-items:center;flex-wrap:wrap;gap:2px 6px;align-self:flex-start;max-width:100%;margin:0;padding:8px 12px;appearance:none;border:0.5px solid var(--dsw-alias-border-l2-darkmode-thin);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:12px;font-weight:400;line-height:18px;text-align:left;cursor:pointer}
.bsr-retry{color:var(--dsw-alias-label-secondary);text-decoration:underline;text-underline-offset:2px}
.bsr-load-error:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.bsr-output{display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:14px;align-items:baseline;width:100%;max-width:100%;max-height:174px;margin:0;padding:12px 16px;overflow-y:auto;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-markdown-code-block);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-markdown-code-block-small,11px/18px var(--ds-font-family-code,monospace))}
.bsr-output-label{position:sticky;top:0;align-self:start;color:var(--dsw-alias-label-caption)}
.bsr-output-text{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;color:inherit}
.bsr-output[data-tone='error'] .bsr-output-text{color:var(--dsw-alias-state-error-primary)}
.bsr-output[data-tone='stopped'] .bsr-output-text{color:var(--dsw-alias-state-warn-label)}
.bsr-lb-root{position:fixed;inset:0;z-index:1000}
.bsr-lb-stage{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;display:flex;align-items:center;justify-content:center;padding:40px}
.bsr-lb-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);-webkit-backdrop-filter:var(--dsw-mask-blur)}
.bsr-lb-img{position:relative;display:block;width:auto;height:auto;max-width:min(100%,1600px);max-height:100%;object-fit:contain;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-input-major);box-shadow:var(--dsw-elevation-prominent);user-select:none}
.bsr-lb-close{position:absolute;top:20px;right:20px;z-index:1;display:grid;place-items:center;width:36px;height:36px;padding:0;appearance:none;border:0.5px solid var(--dsw-alias-border-l2-darkmode-thin);border-radius:999px;corner-shape:round;background:var(--dsw-specific-input-major);color:var(--dsw-alias-label-primary);cursor:pointer}
.bsr-lb-close:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:3px}
@media (prefers-reduced-motion:reduce){
.bsr-row,.bsr-icon-idle,.bsr-chevron-down{transition:none}
.bsr-shine{display:none}
.bsr-shine-inner{animation:none}
}
`

// Browser window with a small search lens. Uses the row's currentColor.
    function BrowserGlyph() {
      return h('svg', { viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: 'false' },
        h('rect', { x: 1.75, y: 2.25, width: 12.5, height: 11.5, rx: 2, stroke: 'currentColor', strokeWidth: 1, vectorEffect: 'non-scaling-stroke' }),
        h('path', { d: 'M1.75 5.5h12.5', stroke: 'currentColor', strokeWidth: 1, vectorEffect: 'non-scaling-stroke' }),
        h('circle', { cx: 6.6, cy: 9.3, r: 2.05, stroke: 'currentColor', strokeWidth: 1, vectorEffect: 'non-scaling-stroke' }),
        h('path', { d: 'M8.1 10.8 10.15 12.85', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke' }))
    }

    function ChevronIcon({ up = false, className }) {
      return h('svg', { className, viewBox: '1 1 14 14', fill: 'none', 'aria-hidden': true, focusable: 'false' },
        h('path', {
          d: up ? 'M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10' : 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
          stroke: 'currentColor', strokeWidth: 1, vectorEffect: 'non-scaling-stroke',
        }))
    }

    function CloseIcon() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: 'false' },
        h('path', { d: 'M2.5 2.5L13.5 13.5', stroke: 'currentColor', strokeWidth: 1, vectorEffect: 'non-scaling-stroke' }),
        h('path', { d: 'M13.5 2.5L2.5 13.5', stroke: 'currentColor', strokeWidth: 1, vectorEffect: 'non-scaling-stroke' }))
    }

    const TITLE_PREFIXES = [
      'Browser snapshot continuation (not the full page)',
      'Browser snapshot (not the full page)',
      'Browser find in page',
      'Browser viewport screenshot',
      'Browser search',
      'Browser page screenshot',
      'Browser full-page screenshot region',
      'Browser full-page screenshot',
      // Titles recorded by earlier releases remain readable in old sessions.
      'Real-browser in-page find',
      'Real-browser viewport',
      'Real-browser web search',
      'Real-browser page',
    ]

    const PREFIX_KIND = {
      'Browser snapshot continuation (not the full page)': 'continuation',
      'Browser snapshot (not the full page)': 'snapshot',
      'Browser find in page': 'find',
      'Browser viewport screenshot': 'viewport',
      'Browser search': 'search',
      'Browser page screenshot': 'fetch',
      'Browser full-page screenshot region': 'region',
      'Browser full-page screenshot': 'full',
      'Real-browser in-page find': 'find',
      'Real-browser viewport': 'viewport',
      'Real-browser web search': 'search',
      'Real-browser page': 'fetch',
    }

    // Read the recorded call arguments. Malformed or missing JSON gives null.
    function readArgs(block) {
      if (!block) return null
      let raw = null
      if (block.phase === 'start' && typeof block.argsRaw === 'string') raw = block.argsRaw
      else if (block.call && typeof block.call.argsRaw === 'string') raw = block.call.argsRaw
      else if (typeof block.argsRaw === 'string') raw = block.argsRaw
      if (raw === null || raw === '') return null
      try {
        const value = JSON.parse(raw)
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null
      } catch (_error) { return null }
    }

    // Parse the text part of the tool result: title, pixel ranges, formats.
    // The pixels themselves come from the attachment.
    function parseResult(block) {
      const parts = Array.isArray(block && block.content) ? block.content : []
      const text = parts.filter((part) => part && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n')
      const images = parts.filter((part) => part && part.type === 'image' && part.attachment && part.attachment.attachmentId).map((part) => part.attachment)
      const lines = text ? text.split(/\r?\n/) : []
      const first = lines[0] || ''
      let title = first
      let kind = null
      for (const prefix of TITLE_PREFIXES) {
        const separator = first.startsWith(prefix + ': ') ? ': ' : first.startsWith(prefix + ' — ') ? ' — ' : null
        if (separator !== null) {
          title = first.slice(prefix.length + separator.length)
          kind = PREFIX_KIND[prefix]
          break
        }
      }
      const browser = /Browser: ([a-z]+) at (\d+)% default scale\./.exec(text)
      const find = /^Find "(.*)", occurrence (\d+) of (\d+) accessible (?:matches|match\(es\)): ([^\n]+)/m.exec(text)
      const results = lines.filter((line) => /^\[\d+\] /.test(line)).length
      const page = /The saved page is (\d+)x(\d+)\s?px/.exec(text)
      const shown = /(?:Pixels shown|Shown pixels): x=(\d+)\.\.(\d+), y=(\d+)\.\.(\d+)\./.exec(text)
      const region = /(?:Region of the saved full-page screenshot|Region from the browser's saved full-page screenshot): (?:output )?(PNG|JPEG) \d+x\d+\s?px from a (\d+)x(\d+)\s?px page, zoom ([0-9.]+)x\./.exec(text)
      const format = /\bSaved format: (PNG|JPEG)\b/i.exec(text) || /\bSaved source format: (PNG|JPEG)\b/i.exec(text) || /\b(?:Bounded snapshot(?: continuation tile)?|Next unseen tile), (?:NOT|not) the full page: (PNG|JPEG)\b/i.exec(text)
      const snapshot = kind === 'continuation' || kind === 'snapshot' || /\b(?:Bounded snapshot(?: continuation tile)?|Next unseen tile), (?:NOT|not) the full page:/i.test(text)
      const continuation = kind === 'continuation' || /\b(?:Bounded snapshot continuation tile, (?:NOT|not)|Next unseen tile, not) the full page:/i.test(text)
      const fullPage = !snapshot && (kind === 'full' || /\bFull-page screenshot \d+x\d+(?:\s?px)?/.test(text))
      const viewport = !snapshot && !fullPage && (kind === 'viewport' || /\bViewport screenshot \d+x\d+(?:\s?px)?/.test(text))
      return {
        text, title: title.trim(), images,
        kind,
        browser: browser ? browser[1] : null,
        scale: browser ? Number(browser[2]) : null,
        results,
        match: find ? {
          text: find[1],
          occurrence: Number(find[2]),
          total: Number(find[3]),
          highlighted: /outlined in amber/i.test(find[4]),
          note: find[4].trim(),
        } : null,
        snapshot,
        continuation,
        final: continuation && /(?:End of saved page: this was the final unseen tile|have now been returned across)/.test(text),
        allReturned: /No unseen continuation remains[.:]/.test(text),
        region: !snapshot && (kind === 'region' || /(?:Region of the saved full-page screenshot|Region from the browser's saved full-page screenshot):/.test(text)),
        regionInfo: region ? { pageWidth: Number(region[2]), pageHeight: Number(region[3]), zoom: Number(region[4]), format: region[1] } : null,
        fullPage,
        viewport,
        frame: /including the browser window frame/.test(text),
        pageWidth: page ? Number(page[1]) : region ? Number(region[2]) : null,
        pageHeight: page ? Number(page[2]) : region ? Number(region[3]) : null,
        shown: shown ? { x1: Number(shown[1]), x2: Number(shown[2]), y1: Number(shown[3]), y2: Number(shown[4]) } : null,
        format: region ? region[1] : format ? format[1] : null,
        explicitFull: /Returned whole because full_page:\s?true was requested/.test(text),
      }
    }

    function oneLine(value) {
      return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
    }

    function smallNumber(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return ''
      return String(Number(number.toFixed(2)))
    }

    function percentNumber(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return ''
      return smallNumber(number) + '%'
    }

    // The row summary is the query, URL or text the user would recognize.
    function summaryFor(toolName, args, info, t) {
      if (toolName === 'browser_search') {
        return args && typeof args.query === 'string' ? oneLine(args.query) : ''
      }
      if (toolName === 'browser_fetch') {
        if (args && typeof args.url === 'string' && oneLine(args.url) !== '') return oneLine(args.url)
        if (args && Number.isInteger(args.result)) return t('summary.result', { number: args.result })
        return info && info.title && info.kind ? oneLine(info.title) : ''
      }
      if (toolName === 'browser_find') {
        if (args && typeof args.text === 'string' && oneLine(args.text) !== '') return oneLine(args.text)
        return info && info.match ? oneLine(info.match.text) : ''
      }
      if (toolName === 'browser_tabs') {
        const action = args && typeof args.action === 'string' ? args.action : 'list'
        const id = args && typeof args.tab === 'string' && oneLine(args.tab) !== '' ? oneLine(args.tab) : null
        if ((action === 'select' || action === 'close') && id) return t('summary.tabs.' + action, { id })
        return t('summary.tabs.list')
      }
      if (toolName !== 'browser_view') return ''
      if (args) {
        if (args.continuation === true) {
          if (info && info.allReturned) return t('summary.repeatedPreview')
          return info && info.final ? t('summary.finalTile') : t('summary.nextTile')
        }
        if (args.full_page === true) return t('summary.wholeSaved')
        if (typeof args.scroll === 'string' && ['top', 'bottom', 'up', 'down'].includes(args.scroll)) return t('summary.scroll.' + args.scroll)
        if (args.region && typeof args.region === 'object' && !Array.isArray(args.region)) {
          const width = percentNumber(args.region.width_percent)
          const height = percentNumber(args.region.height_percent)
          let label = width && height ? t('summary.fragment', { width, height }) : t('summary.region')
          if (Number(args.zoom) > 1) label += ' · ' + t('summary.zoom', { zoom: smallNumber(args.zoom) })
          return label
        }
        if (Number(args.zoom) > 1) return t('summary.zoom', { zoom: smallNumber(args.zoom) })
      }
      if (info && info.allReturned && info.snapshot) return t('summary.repeatedPreview')
      if (info && info.continuation) return info.final ? t('summary.finalTile') : t('summary.nextTile')
      if (info && info.region) return t('summary.region')
      if (info && info.fullPage) return t('badge.whole')
      if (info && info.viewport) return t('badge.live')
      return t('summary.savedShot')
    }

    function titleFor(toolName, t) {
      if (toolName === 'browser_search') return t('kind.search')
      if (toolName === 'browser_fetch') return t('kind.fetch')
      if (toolName === 'browser_view') return t('kind.view')
      if (toolName === 'browser_find') return t('kind.find')
      if (toolName === 'browser_tabs') return t('kind.tabs')
      return 'Browser Search'
    }

    function firstErrorMessage(text, t) {
      const raw = String(text || '').replace(/^\s*Error:\s*/i, '')
      const line = raw.split(/\r?\n/).map((part) => part.trim()).find(Boolean) || ''
      return !line ? t('failedMessage') : line
    }

    function errorTextOf(block, info) {
      if (info.text && info.text.trim() !== '') return info.text.trim()
      const error = block && block.error
      if (error && typeof error.reason === 'string' && error.reason.trim() !== '') return error.reason.trim()
      if (error && typeof error.name === 'string') return error.name
      return ''
    }

    // Fit one image into a 240 px preview box.
    function fitFor(width, height) {
      const naturalWidth = Number(width)
      const naturalHeight = Number(height)
      if (!(naturalWidth > 0 && naturalHeight > 0)) return { width: 240, height: 150, objectPosition: 'center' }
      const natural = naturalWidth / naturalHeight
      const ratio = Math.min(4, Math.max(0.25, natural))
      const box = ratio >= 1 ? { width: 240, height: 240 / ratio } : { width: 240 * ratio, height: 240 }
      const scale = Math.min(1, naturalWidth / box.width, naturalHeight / box.height)
      return {
        width: Math.max(1, Math.round(box.width * scale)),
        height: Math.max(1, Math.round(box.height * scale)),
        objectPosition: natural < 0.25 ? 'center top' : natural > 4 ? 'left center' : 'center',
      }
    }

    function browserLabel(browser, t) {
      const key = String(browser || '').toLowerCase()
      const label = t(key)
      return label === key ? key.charAt(0).toUpperCase() + key.slice(1) : label
    }

    function formatLabel(attachment, info) {
      if (info && info.format) return info.format
      if (attachment && attachment.mediaType === 'image/jpeg') return 'JPEG'
      return 'PNG'
    }

    function rangeDetail(info, t) {
      const shown = info.shown
      if (!shown || !info.pageWidth || !info.pageHeight) return ''
      const xPartial = shown.x1 > 0 || shown.x2 + 1 < info.pageWidth
      const yPartial = shown.y1 > 0 || shown.y2 + 1 < info.pageHeight
      if (xPartial && yPartial) return t('detail.showsXY', { xFrom: shown.x1, xTo: shown.x2, yFrom: shown.y1, yTo: shown.y2, width: info.pageWidth, height: info.pageHeight })
      if (yPartial) return t('detail.showsY', { from: shown.y1, to: shown.y2, height: info.pageHeight })
      if (xPartial) return t('detail.showsX', { from: shown.x1, to: shown.x2, width: info.pageWidth })
      return ''
    }

    // Build the caption: browser and size facts, a badge and an optional detail line.
    function captionModel(info, attachment, t) {
      const facts = []
      if (info.browser) facts.push(browserLabel(info.browser, t))
      if (attachment.width > 0 && attachment.height > 0) facts.push(`${attachment.width} × ${attachment.height} px`)
      facts.push(formatLabel(attachment, info))
      if (info.results > 0) facts.push(t('results', { count: info.results }))
      let badge = null
      let detail = ''
      if (info.continuation && !info.allReturned) {
        badge = { tone: 'warn', text: info.final ? t('badge.finalTile') : t('badge.nextTile') }
        detail = rangeDetail(info, t)
      } else if (info.snapshot) {
        badge = { tone: 'warn', text: t('badge.partial') }
        detail = rangeDetail(info, t)
        if (info.allReturned) detail += (detail ? ' ' : '') + t('detail.allReturned')
      } else if (info.region) {
        badge = { tone: 'info', text: t('badge.region') }
        const region = info.regionInfo
        if (region && region.pageWidth > 0 && region.pageHeight > 0) {
          detail = t('detail.region', { width: region.pageWidth, height: region.pageHeight })
          if (region.zoom > 1) detail += ' · ' + t('detail.zoom', { zoom: smallNumber(region.zoom) })
        } else detail = t('detail.regionGeneric')
      } else if (info.fullPage) {
        badge = { tone: 'info', text: t('badge.whole') }
      } else if (info.kind === 'find') {
        badge = { tone: 'info', text: t('badge.find') }
        if (info.match) detail = info.match.highlighted
          ? t('detail.findHighlighted', { occurrence: info.match.occurrence, total: info.match.total })
          : t('detail.findPlain', { occurrence: info.match.occurrence, total: info.match.total })
      } else if (info.viewport) {
        badge = { tone: 'neutral', text: t('badge.live') }
        if (info.frame) detail = t('detail.withFrame')
      }
      return { facts, badge, detail }
    }

    function Caption({ info, attachment, t }) {
      const model = captionModel(info, attachment, t)
      if (model.facts.length === 0 && model.badge === null && model.detail === '') return null
      return h('figcaption', { className: 'bsr-caption' },
        model.facts.length > 0 || model.badge !== null
          ? h('div', { className: 'bsr-caption-line' },
            model.facts.length > 0 ? h('span', { className: 'bsr-facts' }, model.facts.join(' · ')) : null,
            model.badge !== null
              ? h('span', { className: 'bsr-badge', 'data-tone': model.badge.tone },
                h('span', { className: 'bsr-badge-dot', 'aria-hidden': true }), model.badge.text)
              : null)
          : null,
        model.detail !== '' ? h('div', { className: 'bsr-detail' }, model.detail) : null)
    }

    function useTranslator(props) {
      if (typeof props.t === 'function') return props.t
      return (key, vars) => {
        let value = messages.en[key] || key
        if (vars) value = value.replace(/\{(\w+)\}/g, (_, name) => vars[name] !== undefined ? String(vars[name]) : '')
        return value
      }
    }

    // Prefer the host's useDisclosure hook so open state follows the Turn.
    // Fall back to local state when an older host does not pass the hook.
    function WithHostDisclosure(props) {
      const disclosure = props.useDisclosure()
      return h(BrowserSearchView, Object.assign({}, props, { disclosure }))
    }

    function WithLocalDisclosure(props) {
      const [expanded, setExpanded] = useState(false)
      const toggle = useCallback(() => setExpanded((value) => !value), [])
      return h(BrowserSearchView, Object.assign({}, props, { disclosure: { expanded, toggle } }))
    }

    function BrowserSearchPreview(props) {
      return typeof props.useDisclosure === 'function'
        ? h(WithHostDisclosure, props)
        : h(WithLocalDisclosure, props)
    }

    function BrowserSearchView(props) {
      const { phase, block, loadImage, toolName='browser_search', disclosure } = props
      const t = useTranslator(props)
      const isResult = phase === 'result' || Boolean(block && block.kind === 'tool-result')
      const args = readArgs(block)
      const info = parseResult(isResult ? block : null)
      const attachment = info.images[0] || null
      const attachmentId = attachment ? attachment.attachmentId : null
      const stopped = isResult && ((block.error && block.error.code === 'interrupted') || Boolean(block.meta && typeof block.meta === 'object' && block.meta.stopped === true))
      const isError = isResult && Boolean(block.isError) && !stopped
      const state = !isResult ? (phase === 'preparing' ? 'preparing' : 'running') : stopped ? 'stopped' : isError ? 'error' : 'ok'
      const running = state === 'preparing' || state === 'running'
      const rawText = isResult ? info.text.trim() : ''
      const errorText = isError ? errorTextOf(block, info) : ''
      const canShowImage = isResult && state === 'ok' && Boolean(attachment)
      const expandable = canShowImage || (isResult && rawText !== '')
      const open = Boolean(disclosure.expanded) && expandable

      const [loaded, setLoaded] = useState(null)
      const [failedId, setFailedId] = useState(null)
      const [attempt, setAttempt] = useState(0)
      const [lightboxOpen, setLightboxOpen] = useState(false)
      const openerRef = useRef(null)
      const closeRef = useRef(null)
      const retryRef = useRef(null)

      let peeked = null
      if (attachment && typeof loadImage === 'function' && typeof loadImage.peek === 'function') {
        try {
          const value = loadImage.peek(attachment)
          if (typeof value === 'string') peeked = value
        } catch (_error) { /* a peek is an optional cache */ }
      }
      const src = loaded && loaded.id === attachmentId ? loaded.url : peeked
      const failed = attachmentId !== null && failedId === attachmentId

      // Fetch the attachment only when the row is opened. Ignore results for
      // an attachment that is no longer current.
      useEffect(() => {
        if (!canShowImage || !open || attachmentId === null) return undefined
        let live = true
        setFailedId(null)
        let cached = null
        try {
          if (typeof loadImage === 'function' && typeof loadImage.peek === 'function') {
            const value = loadImage.peek(attachment)
            if (typeof value === 'string') cached = value
          }
        } catch (_error) { /* fall through to the async loader */ }
        setLoaded(cached === null ? null : { id: attachmentId, url: cached })
        if (typeof loadImage !== 'function') { setFailedId(attachmentId); return undefined }
        try {
          Promise.resolve(loadImage(attachment)).then((url) => {
            if (!live) return
            if (typeof url === 'string' && url !== '') { setLoaded({ id: attachmentId, url }); setFailedId(null) }
            else setFailedId(attachmentId)
          }, () => { if (live) setFailedId(attachmentId) })
        } catch (_error) { if (live) setFailedId(attachmentId) }
        return () => { live = false }
        // attachmentId identifies the attachment. The object itself is new on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [canShowImage, open, attachmentId, loadImage, attempt])

      const closeLightbox = useCallback(() => setLightboxOpen(false), [])
      useEffect(() => {
        if (!lightboxOpen) return undefined
        const restore = openerRef.current
        const onKeyDown = (event) => {
          if (event.defaultPrevented) return
          if (event.key === 'Escape') { event.stopPropagation(); closeLightbox() }
          if (event.key === 'Tab') { event.preventDefault(); if (closeRef.current) closeRef.current.focus() }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
          window.removeEventListener('keydown', onKeyDown, true)
          if (restore && typeof restore.focus === 'function') restore.focus()
        }
      }, [lightboxOpen, closeLightbox])

      // A failed load replaces the focused frame with the retry control.
      // Move focus with it and let role=alert announce the failure.
      useEffect(() => {
        if (open && failed && retryRef.current) retryRef.current.focus()
      }, [open, failed])

      const retry = useCallback(() => { setFailedId(null); setLoaded(null); setAttempt((value) => value + 1) }, [])
      const onImageError = useCallback(() => {
        setLightboxOpen(false)
        setLoaded(null)
        if (attachmentId !== null) setFailedId(attachmentId)
      }, [attachmentId])

      const onRowToggle = disclosure.toggle
      const onRowClick = expandable ? onRowToggle : undefined
      const onRowKeyDown = expandable
        ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onRowToggle() } }
        : undefined

      const title = titleFor(toolName, t)
      const argumentSummary = summaryFor(toolName, args, info, t)
      let summary = argumentSummary
      let summaryTone = null
      if (state === 'preparing') summary = t('summary.opening')
      else if (state === 'error') { summary = errorText ? firstErrorMessage(errorText, t) : t('failedMessage'); summaryTone = 'error' }
      else if (state === 'stopped') { summary = [argumentSummary, t('state.stopped')].filter(Boolean).join(' · '); summaryTone = 'stopped' }

      const statusLabel = state === 'preparing' ? t('state.preparing') : state === 'running' ? t('state.running') : state === 'error' ? t('state.error') : state === 'stopped' ? t('state.stopped') : null

      const glyph = h(BrowserGlyph)
      const leading = open
        ? h(ChevronIcon, { up: true })
        : expandable
          ? h(Fragment, null, h('span', { className: 'bsr-icon-idle' }, glyph), h(ChevronIcon, { className: 'bsr-chevron-down' }))
          : glyph

      const lineParts = [
        h('span', { key: 'title', className: 'bsr-title' }, title),
        summary !== '' ? h('span', { key: 'sep', className: 'bsr-sep', 'aria-hidden': true }) : null,
        summary !== '' ? h('span', { key: 'summary', className: 'bsr-summary', 'data-tone': summaryTone || undefined }, summary) : null,
      ]

      let body = null
      if (open) {
        if (canShowImage && !failed) {
          const fit = fitFor(attachment.width, attachment.height)
          const frame = h('button', {
            ref: openerRef,
            type: 'button',
            className: 'bsr-frame',
            style: { width: fit.width + 'px', height: fit.height + 'px' },
            'data-loading': src ? undefined : 'true',
            'aria-label': src ? t('open') : t('loading'),
            'aria-busy': src ? undefined : 'true',
            title: src ? t('open') : t('loading'),
            onClick: () => { if (src) setLightboxOpen(true) },
          }, src
            ? h('img', { className: 'bsr-img', src, alt: info.title || t('dialog'), draggable: false, style: { objectPosition: fit.objectPosition }, onError: onImageError })
            : h('span', { className: 'bsr-frame-state', role: 'status' }, t('loading')))
          body = h('div', { className: 'bsr-body' },
            h('figure', { className: 'bsr-figure' },
              frame,
              h(Caption, { info, attachment, t })))
        } else if (canShowImage && failed) {
          body = h('div', { className: 'bsr-body' },
            h('div', { className: 'bsr-load-alert', role: 'alert' },
              h('button', { ref: retryRef, type: 'button', className: 'bsr-load-error', onClick: retry, 'aria-label': t('unavailable') + '. ' + t('retry') },
                h('span', null, t('unavailable')), ' ', h('span', { className: 'bsr-retry' }, t('retry')))))
        } else if (rawText !== '') {
          body = h('div', { className: 'bsr-body' },
            h('div', { className: 'bsr-output', 'data-tone': state === 'error' ? 'error' : state === 'stopped' ? 'stopped' : 'ok', role: state === 'error' ? 'alert' : undefined },
              h('span', { className: 'bsr-output-label', 'aria-hidden': true }, t('output')),
              h('span', { className: 'bsr-output-text' }, rawText)))
        }
      }

      const lightbox = lightboxOpen && src && attachmentId !== null
        ? createPortal(h('div', { className: 'bsr-lb-root', role: 'dialog', 'aria-modal': true, 'aria-label': t('dialog') },
          h('div', { className: 'bsr-lb-stage' },
            h('div', { className: 'bsr-lb-mask', 'aria-hidden': true, onMouseDown: closeLightbox }),
            h('img', { className: 'bsr-lb-img', src, alt: info.title || t('dialog'), draggable: false, onError: onImageError }),
            h('button', { ref: closeRef, type: 'button', className: 'bsr-lb-close', 'aria-label': t('close'), title: t('close'), autoFocus: true, onClick: closeLightbox }, h(CloseIcon)))), document.body)
        : null

      return h(Fragment, null,
        h('div', { className: 'bsr', 'data-tool': toolName, 'data-state': state, 'data-open': open || undefined, 'aria-busy': running || undefined },
          statusLabel !== null ? h('span', { className: 'bsr-sr' }, statusLabel) : null,
          h('div', { className: 'bsr-head' },
            h('div', {
              className: 'bsr-row',
              'data-expandable': expandable || undefined,
              role: expandable ? 'button' : undefined,
              tabIndex: expandable ? 0 : undefined,
              'aria-expanded': expandable ? open : undefined,
              title: state === 'error' ? summary : undefined,
              onClick: onRowClick,
              onKeyDown: onRowKeyDown,
            },
              h('span', { className: 'bsr-leading', 'aria-hidden': true }, leading),
              h('span', { className: 'bsr-line' },
                h('span', { className: 'bsr-line-base' }, lineParts),
                running ? h('span', { className: 'bsr-shine', 'aria-hidden': true }, h('span', { className: 'bsr-shine-inner' }, lineParts)) : null))),
          body),
        lightbox)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-bsr-styles', '')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => style.remove()
        })
        ctx.effect(() => ctx.locale.register(NS, messages))
        const keys = ['browser_search', 'browser_fetch', 'browser_view', 'browser_find', 'browser_tabs']
        for (const key of keys) {
          ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
            name: 'tool.call.toolview', key, locale: NS,
          }, BrowserSearchPreview))
        }
      },
    }
  },
})
