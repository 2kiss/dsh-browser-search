// Browser Search — DSH Client preview.
// Literally shows the screenshot attachment returned to the model, as a compact
// "model view" window in the conversation. Click opens an uncropped lightbox.
window.__ModuleLoader__.load({
  id: '@local/dsh-browser-search',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const { Fragment, useState, useEffect, useCallback } = React
    const h = React.createElement
    const NS = 'browserSearch'

    const messages = {
      en: {
        region: 'Browser Search model preview',
        eyebrow: 'BROWSER SEARCH',
        'kind.search': 'Web search',
        'kind.fetch': 'Page opened',
        'kind.view': 'Page screenshot',
        'kind.find': 'Find in page',
        running: 'Opening browser…',
        runningHint: 'Once access is approved, the screenshot sent to the model will appear here.',
        loading: 'Loading screenshot…',
        unavailable: 'Screenshot could not be loaded',
        retry: 'Load the screenshot again',
        failed: 'Browser Search call failed',
        open: 'Open the screenshot the model received',
        delivered: 'Screenshot sent to the model',
        enlarge: 'Enlarge',
        modelView: 'Model view',
        results_one: '{{count}} result',
        results_other: '{{count}} results',
        zoom: '{{percent}}% scale',
        snapshot: 'Snapshot ≤2048px',
        continuation: 'Next unseen tile',
        close: 'Close',
        dialog: 'Screenshot received by the model',
        firefox: 'Firefox',
        edge: 'Edge',
        'state.ok': 'Ready',
      },
      ru: {
        region: 'Превью Browser Search — что видит модель',
        eyebrow: 'BROWSER SEARCH',
        'kind.search': 'Веб-поиск',
        'kind.fetch': 'Страница открыта',
        'kind.view': 'Снимок страницы',
        'kind.find': 'Поиск по странице',
        running: 'Открываю браузер…',
        runningHint: 'Если пользователь разрешит доступ, здесь появится скриншот, который получит модель.',
        loading: 'Загрузка снимка…',
        unavailable: 'Не удалось загрузить снимок',
        retry: 'Загрузить снимок ещё раз',
        failed: 'Вызов Browser Search завершился ошибкой',
        open: 'Открыть скриншот, который получила модель',
        delivered: 'Снимок передан модели',
        enlarge: 'Увеличить',
        modelView: 'Видит модель',
        results_one: '{{count}} результат',
        results_other: '{{count}} результатов',
        zoom: 'масштаб {{percent}}%',
        snapshot: 'Снапшот ≤2048px',
        continuation: 'Продолжение',
        close: 'Закрыть',
        dialog: 'Скриншот, полученный моделью',
        firefox: 'Firefox',
        edge: 'Edge',
        'state.ok': 'Готово',
      },
    }

    const CSS = `
.bsv-card{--bsv-cyan:#38bdf8;--bsv-blue:#2563eb;--bsv-amber:#fbbf24;position:relative;display:block;box-sizing:border-box;width:min(100%,432px);max-width:100%;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:18px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 12px 34px rgba(2,8,23,.15),0 2px 7px rgba(2,8,23,.08);overflow:hidden;font-family:inherit;line-height:1.35}
.bsv-card::before{content:"";position:absolute;inset:0 0 auto 0;height:2px;background:linear-gradient(90deg,var(--bsv-cyan),#818cf8 48%,var(--bsv-amber));opacity:.95}
.bsv-card.bsv-enter{animation:bsv-arrive .34s cubic-bezier(.2,.8,.2,1) both}
.bsv-head{display:flex;align-items:center;gap:10px;min-width:0;margin-bottom:10px}
.bsv-mark{display:grid;place-items:center;flex:0 0 auto;width:32px;height:32px;border-radius:10px;color:#fff;background:linear-gradient(145deg,#0ea5e9,#2563eb);box-shadow:0 4px 11px rgba(37,99,235,.28)}
.bsv-heading{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1 1 auto}
.bsv-eyebrow{font-size:9.5px;font-weight:750;letter-spacing:.115em;line-height:1.25;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.bsv-title{font-size:13px;font-weight:650;line-height:1.35;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bsv-chips{display:flex;gap:4px;align-items:center;flex:0 0 auto}
.bsv-chip{display:inline-flex;align-items:center;height:20px;padding:0 7px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:10px;font-weight:600;line-height:1;white-space:nowrap}
.bsv-chip.bsv-brand{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 20%,transparent)}
.bsv-frame{position:relative;display:block;width:100%;padding:0;margin:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:#0b1220;color:#e2e8f0;cursor:zoom-in;appearance:none;text-align:left;isolation:isolate;box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}
.bsv-frame:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.bsv-frame.bsv-wait{cursor:default}
.bsv-frame.bsv-tall{background:radial-gradient(120% 130% at 50% 0%,#172554 0%,#0b1220 58%,#090e1a 100%)}
.bsv-img{display:block;width:100%;height:100%;object-fit:contain;transition:transform .45s cubic-bezier(.2,.8,.2,1),filter .3s ease}
.bsv-frame:hover .bsv-img{transform:scale(1.025);filter:saturate(1.04)}
.bsv-frame:hover .bsv-viewtag{background:rgba(8,15,30,.86);border-color:rgba(125,211,252,.42)}
.bsv-viewtag{position:absolute;right:8px;bottom:8px;display:inline-flex;align-items:center;gap:5px;height:23px;padding:0 9px;border:1px solid rgba(255,255,255,.18);border-radius:999px;background:rgba(8,15,30,.72);color:#f8fafc;font-size:10px;font-weight:650;letter-spacing:.01em;line-height:1;pointer-events:none;backdrop-filter:blur(9px);-webkit-backdrop-filter:blur(9px);transition:background .2s ease,border-color .2s ease;box-shadow:0 3px 12px rgba(0,0,0,.24)}
.bsv-pulse{width:6px;height:6px;border-radius:50%;background:var(--bsv-cyan);box-shadow:0 0 0 3px rgba(56,189,248,.18)}
.bsv-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding:0 2px;min-height:18px}
.bsv-status,.bsv-hint{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;line-height:1.2;white-space:nowrap}
.bsv-status{color:var(--dsw-alias-label-secondary);font-weight:550;min-width:0;overflow:hidden;text-overflow:ellipsis}
.bsv-hint{color:var(--dsw-alias-brand-primary);font-weight:600;flex:0 0 auto}
.bsv-dot{display:inline-block;width:6px;height:6px;flex:0 0 auto;border-radius:50%;background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 15%,transparent)}
.bsv-skeleton{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;width:100%;min-height:190px;overflow:hidden;color:#cbd5e1;background:radial-gradient(120% 120% at 15% 10%,#172554 0%,#0b1220 58%,#090e1a 100%);cursor:default}
.bsv-skeleton::after{content:"";position:absolute;inset:0;background:linear-gradient(105deg,transparent 25%,rgba(148,163,184,.11) 44%,rgba(186,230,253,.16) 50%,rgba(148,163,184,.11) 56%,transparent 75%);transform:translateX(-100%);animation:bsv-sheen 1.75s ease-in-out infinite}
.bsv-orbit{position:relative;display:grid;place-items:center;width:44px;height:44px;border-radius:14px;color:#e0f2fe;background:rgba(56,189,248,.12);border:1px solid rgba(125,211,252,.24)}
.bsv-orbit::after{content:"";position:absolute;inset:-5px;border-radius:18px;border:1.5px solid transparent;border-top-color:var(--bsv-cyan);border-right-color:rgba(129,140,248,.6);animation:bsv-spin 1.15s linear infinite}
.bsv-loading-text{position:relative;z-index:1;font-size:11px;font-weight:550;letter-spacing:.01em;color:#cbd5e1}
.bsv-running-note{margin:0;padding:1px 2px 0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5}
.bsv-error{display:flex;align-items:flex-start;gap:9px;padding:10px 11px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 25%,var(--dsw-alias-border-l1));border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.bsv-error-icon{display:grid;place-items:center;flex:0 0 auto;width:19px;height:19px;margin-top:1px;border-radius:50%;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 15%,transparent);font-size:12px;font-weight:800;line-height:1}
.bsv-error strong{display:block;margin-bottom:1px;font-weight:650;color:var(--dsw-alias-label-primary)}
.bsv-error span.bsv-error-body{display:block;color:var(--dsw-alias-label-secondary);font-size:11px}
.bsv-lightbox{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:22px;box-sizing:border-box;background:rgba(2,6,23,.82);backdrop-filter:blur(11px);-webkit-backdrop-filter:blur(11px);animation:bsv-fade .16s ease both}
.bsv-lightbox-inner{display:flex;flex-direction:column;gap:10px;max-width:min(96vw,1640px);max-height:94vh;min-width:0}
.bsv-lightbox-bar{display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:0;color:#f8fafc}
.bsv-lightbox-title{display:flex;align-items:center;gap:9px;min-width:0;font-size:13px;font-weight:600}
.bsv-lightbox-title span.bsv-lb-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:min(70vw,900px)}
.bsv-close{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;height:30px;padding:0 11px;border:1px solid rgba(255,255,255,.18);border-radius:999px;background:rgba(255,255,255,.09);color:#f8fafc;font:inherit;font-size:11px;font-weight:600;cursor:pointer;transition:background .16s ease}
.bsv-close:hover{background:rgba(255,255,255,.17)}
.bsv-close:focus-visible{outline:2px solid var(--bsv-cyan);outline-offset:2px}
.bsv-lightbox-img{display:block;max-width:min(96vw,1640px);max-height:calc(94vh - 44px);width:auto;height:auto;object-fit:contain;border-radius:12px;border:1px solid rgba(255,255,255,.14);box-shadow:0 28px 90px rgba(0,0,0,.55);background:#0b1220}
@keyframes bsv-arrive{from{opacity:0;transform:translateY(5px) scale(.992)}to{opacity:1;transform:none}}
@keyframes bsv-fade{from{opacity:0}to{opacity:1}}
@keyframes bsv-spin{to{transform:rotate(360deg)}}
@keyframes bsv-sheen{to{transform:translateX(100%)}}
@media (max-width:520px){.bsv-card{width:100%;padding:10px;border-radius:16px}.bsv-chip.bsv-optional{display:none}.bsv-hint{display:none}.bsv-lightbox{padding:10px}.bsv-lightbox-img{max-width:96vw;border-radius:9px}}
@media (prefers-reduced-motion:reduce){.bsv-card.bsv-enter,.bsv-lightbox{animation:none}.bsv-orbit::after,.bsv-skeleton::after{animation:none}.bsv-img,.bsv-viewtag,.bsv-close{transition:none}.bsv-frame:hover .bsv-img{transform:none}}
`

    function SearchMark({ size = 18, strokeWidth = 1.9 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('circle', { cx: 10.6, cy: 10.6, r: 6.5, stroke: 'currentColor', strokeWidth }),
        h('path', { d: 'M15.5 15.5L21 21', stroke: 'currentColor', strokeWidth, strokeLinecap: 'round' }),
        h('path', { d: 'M7.4 10.6h6.4M10.6 7.4v6.4', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', opacity: .86 }))
    }

    function ExpandIcon({ size = 11 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9', stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function EyeIcon({ size = 12 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M1.4 8s2.3-4.1 6.6-4.1S14.6 8 14.6 8s-2.3 4.1-6.6 4.1S1.4 8 1.4 8Z', stroke: 'currentColor', strokeWidth: 1.35, strokeLinejoin: 'round' }),
        h('circle', { cx: 8, cy: 8, r: 1.9, fill: 'currentColor' }))
    }

    function parseResult(block) {
      const parts = Array.isArray(block && block.content) ? block.content : []
      const text = parts.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
      const first = text.split('\n')[0] || ''
      let title = first
      for (const prefix of ['Browser snapshot continuation (not the full page)', 'Browser snapshot (not the full page)', 'Real-browser in-page find', 'Real-browser viewport', 'Real-browser web search', 'Real-browser page', 'Browser full-page screenshot region', 'Browser full-page screenshot']) {
        const separator = title.startsWith(prefix + ': ') ? ': ' : title.startsWith(prefix + ' — ') ? ' — ' : null
        if (separator) { title = title.slice(prefix.length + separator.length); break }
      }
      const meta = /Browser: ([a-z]+) at (\d+)% default scale\./.exec(text)
      const resultLines = text.split('\n').filter((line) => /^\[\d+\] /.test(line)).length
      const match = /^Find "(.+?)", occurrence/.exec(text)
      const images = parts.filter((p) => p && p.type === 'image' && p.attachment && p.attachment.attachmentId).map((p) => p.attachment)
      return {
        title: title.trim(), text,
        browser: meta ? meta[1] : null,
        scale: meta ? Number(meta[2]) : null,
        results: resultLines,
        match: match ? match[1] : null,
        snapshot: first.startsWith('Browser snapshot'),
        continuation: first.startsWith('Browser snapshot continuation'),
        images,
      }
    }

    function BrowserSearchPreview(props) {
      const { phase, block, loadImage, toolName } = props
      const t = typeof props.t === 'function' ? props.t : (key, vars) => {
        let value = (messages.en[key] || key).replace(/\{\{(\w+)\}\}/g, (_, k) => vars && vars[k] !== undefined ? String(vars[k]) : '')
        return value
      }
      const [src, setSrc] = useState(null)
      const [failed, setFailed] = useState(false)
      const [attempt, setAttempt] = useState(0)
      const [open, setOpen] = useState(false)
      const info = parseResult(block)
      const attachment = info.images[0]
      const isResult = phase === 'result'
      const isError = isResult && Boolean(block && block.isError)
      const close = useCallback(() => setOpen(false), [])
      const retry = useCallback(() => { setFailed(false); setSrc(null); setAttempt((n) => n + 1) }, [])

      useEffect(() => {
        if (!isResult || isError || !attachment || typeof loadImage !== 'function') return undefined
        let live = true
        setFailed(false)
        try {
          const peeked = typeof loadImage.peek === 'function' ? loadImage.peek(attachment) : undefined
          if (peeked) setSrc(peeked)
          Promise.resolve(loadImage(attachment)).then((url) => { if (live) { setSrc(url); setFailed(false) } }, () => { if (live) setFailed(true) })
        } catch (_loadError) { setFailed(true) }
        return () => { live = false }
      }, [isResult, isError, attachment && attachment.attachmentId, loadImage, attempt])

      useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [open])

      const kindKey = toolName === 'browser_fetch' ? 'kind.fetch' : toolName === 'browser_view' ? 'kind.view' : toolName === 'browser_find' ? 'kind.find' : 'kind.search'
      const browserName = info.browser ? t(info.browser) : t('browser')
      const viewTag = h(Fragment, null,
        h('span', { className: 'bsv-viewtag', 'aria-hidden': true }, h('span', { className: 'bsv-pulse' }), t('modelView')))

      if (!isResult) {
        return h(Fragment, null,
          h('style', null, CSS),
          h('article', { className: 'bsv-card bsv-enter', 'aria-label': t('region'), 'aria-busy': true },
            h('div', { className: 'bsv-head' },
              h('span', { className: 'bsv-mark' }, h(SearchMark, { size: 17 })),
              h('div', { className: 'bsv-heading' }, h('span', { className: 'bsv-eyebrow' }, t('eyebrow')), h('span', { className: 'bsv-title' }, t(kindKey)))),
            h('div', { className: 'bsv-frame bsv-wait', style: { aspectRatio: '16 / 10' } },
              h('div', { className: 'bsv-skeleton', role: 'status' },
                h('span', { className: 'bsv-orbit' }, h(SearchMark, { size: 21 })),
                h('span', { className: 'bsv-loading-text' }, t('running')))),
            h('p', { className: 'bsv-running-note' }, t('runningHint'))))
      }

      if (isError || !attachment) {
        let message = (info.text || '').replace(/^Error:\s*/i, '').split('\n')[0]
        if (!message || message.startsWith('Real-browser')) message = t('failed')
        return h(Fragment, null,
          h('style', null, CSS),
          h('article', { className: 'bsv-card bsv-enter', 'aria-label': t('region') },
            h('div', { className: 'bsv-head' },
              h('span', { className: 'bsv-mark' }, h(SearchMark, { size: 17 })),
              h('div', { className: 'bsv-heading' }, h('span', { className: 'bsv-eyebrow' }, t('eyebrow')), h('span', { className: 'bsv-title' }, t(kindKey)))),
            h('div', { className: 'bsv-error', role: 'alert' },
              h('span', { className: 'bsv-error-icon', 'aria-hidden': true }, '!'),
              h('div', null, h('strong', null, t('failed')), h('span', { className: 'bsv-error-body' }, message)))))
      }

      const rawRatio = attachment.width && attachment.height ? attachment.width / attachment.height : 1.6
      const tall = rawRatio < 0.8
      const ratio = tall ? '16 / 10' : `${attachment.width} / ${attachment.height}`
      const chips = []
      if (info.browser) chips.push(h('span', { key: 'browser', className: 'bsv-chip bsv-brand' }, browserName))
      if (info.snapshot) chips.push(h('span', { key: 'snapshot', className: 'bsv-chip' }, t(info.continuation ? 'continuation' : 'snapshot')))
      if (info.scale && !info.snapshot) chips.push(h('span', { key: 'scale', className: 'bsv-chip bsv-optional' }, t('zoom', { percent: info.scale })))
      if (info.results > 0) chips.push(h('span', { key: 'results', className: 'bsv-chip bsv-optional' }, t(info.results === 1 ? 'results_one' : 'results_other', { count: info.results })))

      const preview = failed
        ? h('div', { className: 'bsv-skeleton', role: 'status' }, h('span', { className: 'bsv-orbit' }, h(SearchMark, { size: 21 })), h('span', { className: 'bsv-loading-text' }, t('unavailable')))
        : src
          ? h(Fragment, null, h('img', { className: 'bsv-img', src, alt: info.title || t('dialog'), draggable: false }), viewTag)
          : h('div', { className: 'bsv-skeleton', role: 'status' }, h('span', { className: 'bsv-orbit' }, h(SearchMark, { size: 21 })), h('span', { className: 'bsv-loading-text' }, t('loading')))

      const lightbox = open && src ? createPortal(
        h('div', { className: 'bsv-lightbox', role: 'dialog', 'aria-modal': true, 'aria-label': t('dialog'), onClick: close },
          h('div', { className: 'bsv-lightbox-inner', onClick: (event) => event.stopPropagation() },
            h('div', { className: 'bsv-lightbox-bar' },
              h('div', { className: 'bsv-lightbox-title' }, h('span', { className: 'bsv-mark', style: { width: 26, height: 26, borderRadius: 8 } }, h(SearchMark, { size: 14 })), h('span', { className: 'bsv-lb-name' }, info.title || t('dialog'))),
              h('button', { type: 'button', className: 'bsv-close', onClick: close, autoFocus: true }, t('close'), '  ×')),
            h('img', { className: 'bsv-lightbox-img', src, alt: info.title || t('dialog'), draggable: false })),
          h('style', null, CSS)),
        document.body) : null

      return h(Fragment, null,
        h('style', null, CSS),
        h('article', { className: 'bsv-card bsv-enter', 'aria-label': t('region') },
          h('div', { className: 'bsv-head' },
            h('span', { className: 'bsv-mark' }, h(SearchMark, { size: 17 })),
            h('div', { className: 'bsv-heading' }, h('span', { className: 'bsv-eyebrow' }, t('eyebrow')), h('span', { className: 'bsv-title', title: info.title || t(kindKey) }, info.title || t(kindKey))),
            chips.length > 0 ? h('div', { className: 'bsv-chips' }, chips) : null),
          h('button', {
            type: 'button', className: `bsv-frame${tall ? ' bsv-tall' : ''}${failed || !src ? ' bsv-wait' : ''}`, style: { aspectRatio: ratio },
            title: failed ? t('retry') : src ? t('open') : t('loading'),
            'aria-label': failed ? t('retry') : t('open'),
            onClick: failed ? retry : src ? () => setOpen(true) : undefined, tabIndex: failed ? 0 : undefined,
          }, preview),
          h('div', { className: 'bsv-foot' },
            h('span', { className: 'bsv-status' }, h('span', { className: 'bsv-dot', 'aria-hidden': true }), t('delivered')),
            h('span', { className: 'bsv-hint', 'aria-hidden': true }, t('enlarge'), h(ExpandIcon, { size: 10 })))),
        lightbox)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, messages))
        const keys = ['browser_search', 'browser_fetch', 'browser_view', 'browser_find']
        for (const key of keys) {
          ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
            name: 'tool.call.toolview', key, locale: NS,
          }, BrowserSearchPreview))
        }
      },
    }
  },
})
