# Browser Search (_dsh-browser-search_)

Google search and page screenshots for DeepSeek Harness on Windows, in installed Firefox or Microsoft Edge.

Browser Search is a plugin for DeepSeek Harness that lets an agent search Google, open pages and inspect screenshots rendered by an installed browser. Firefox and Microsoft Edge are supported. The browser runs on a separate hidden Windows desktop with a temporary profile, so it does not take focus or the clipboard from the user.

The repository and the distribution archive are named `dsh-browser-search`; the package identifier is `@local/dsh-browser-search` and Browser Search is the display name. Current source version: `0.3.0-alpha.7`. Requires DSH `0.3.0-rc.4` or newer.

## Table of Contents

- [Security](#security)
- [Install](#install)
- [Usage](#usage)
- [How screenshots are made](#how-screenshots-are-made)
- [Limitations](#limitations)
- [Development](#development)
- [Maintainers](#maintainers)
- [Contributing](#contributing)
- [License](#license)

## Security

The first browser call asks for the user's consent through a DSH question card. Subagents cannot grant consent; the call has to run in a root session. The answer is stored in `%DSH_HOME%\browser-search\consent.json`. Deleting that file revokes permission, and a refusal writes nothing.

The browser uses a temporary profile that is separate from the user's sign-ins, history and extensions. It runs on a non-displayed desktop inside `WinSta0`; the user's desktop focus and clipboard are not touched. Closing the plugin or DSH closes the browser and removes the temporary profile and screenshots. The model sees only the screenshots returned by the tools. The temporary Firefox profile also disables the Windows system-notification backend, so Firefox's own Screenshot warnings (for example, that an oversized capture was cropped) stay inside the non-displayed desktop instead of appearing as toasts on the user's desktop.

To report a vulnerability, follow [SECURITY.md](SECURITY.md). Do not open a public issue for security problems.

## Install

Requirements: Windows, DSH `0.3.0-rc.4` or newer, Node.js and npm for packaging, and Firefox and/or Microsoft Edge installed. The package includes the prebuilt `native/BrowserSearchHost.exe`, so users do not need a C# compiler.

Published archives are on the [Releases](https://github.com/2kiss/dsh-browser-search/releases) page. The latest published prerelease is `v0.3.0-alpha.4`, which predates the bounded snapshots described below. Current `main` is `0.3.0-alpha.7`. To package the current source:

```powershell
Set-Location plugins/browser-search
npm pack
```

Then install the resulting `.tgz` in DSH Desktop:

1. Open Plugins, then Installed, then Add plugin.
2. Enter the absolute path to the `.tgz`, or the URL of a release asset, and confirm Install.
3. Keep Browser Search enabled and start a normal root-session chat.
4. On the first browser call, allow access in the consent card. The first launch can take a while while the private browser starts.

## Usage

Ask the agent to search or open a page. For example: "Открой https://example.com и покажи страницу." The tools are also available directly to an agent that has the plugin loaded.

### Default capture

`browser_search` and `browser_fetch` ask the browser to save its own full-page capture. The result depends on the size of that image:

- Up to 2048 px wide and 2048 px high: the whole file is returned, as PNG from Firefox or JPEG from Edge.
- Larger on either side: one PNG tile is returned, cut from the top-left corner at 1:1 pixels and at most 2048x2048 px. The text starts with `Browser snapshot (not the full page)` and includes the page size, the pixel box shown and the command for the next part.
- With `full_page: true`: the complete saved page is returned in one attachment, even if it is larger than 2048 px.

The original file stays in the temporary folder for the current browser session. A snapshot, a continuation tile and a region are all read from that one file. The host never shrinks a huge screenshot into an unreadable thumbnail. If a whole-page Firefox or Edge original exceeds 16,000,000 source pixels, 8192 px per side or 32 MiB, the whole-page request returns the first readable 1:1 bounded tile instead, sets `captureFallback` with `kind: "bounded-preview"` and keeps the unchanged original available for continuation and source-resolution `region` reads. If Firefox cannot finish its native full-page capture even after a retry, `browser_fetch` or `browser_search` returns a readable live viewport screenshot with `captureFallback.kind: "live-viewport"` instead of surfacing an error notification.

```js
browser_search({ query: "web browser standards" })
browser_fetch({ url: "https://example.com/" })
```

### Continuation

A bounded snapshot is only the first tile of a large page. Request the next unseen tile with `continuation`:

```js
browser_view({ continuation: true })
```

Each call returns the next unseen tile of the same saved page, up to 2048x2048 px, in row order. Earlier tiles are not repeated and the browser is not asked to capture again. After the last tile, the result says that the whole saved page has been delivered. Calling `continuation` after that returns an error.

### Whole-page capture

Pass `full_page: true` to search or fetch when the whole page is needed upfront, or use it with `browser_view` after a bounded snapshot to retrieve the saved original, including parts already shown:

```js
browser_search({ query: "web browser", full_page: true })
browser_fetch({ url: "https://en.wikipedia.org/wiki/Web_browser", full_page: true })
browser_view({ full_page: true })
```

A tall original can be very large and DSH may scale it down for display. `full_page: false` in search or fetch requests a live viewport capture with the browser window frame.

`browser_view({})` without arguments returns a saved page whole only if it fits within 2048 px. For a larger page it returns just the top tile.

### Regions, zoom and live scrolling

Use `region` to read any rectangle of the saved full-page image. Percentages are relative to the whole page, and `zoom` from 1 to 4 enlarges existing pixels. Pass `scroll` and optional `pages` to move the live viewport instead:

```js
browser_view({ region: { x_percent: 0, y_percent: 30, width_percent: 100, height_percent: 20 }, zoom: 1.2 })
browser_view({ scroll: "down", pages: 1 })
browser_find({ text: "HTML", occurrence: 1 })
```

`browser_find` locates text on the live page, scrolls the match into view and outlines it in amber on a viewport screenshot. It does not change the saved full-page original or the continuation position.

### Tools

| Tool | Purpose |
| --- | --- |
| `browser_search` | Searches Google in installed Firefox or Edge. Returns a screenshot and numbered organic web results in visible order, including results below the visible area. AI-overview citations, `Read more`, translate controls, sitelinks and related-question fragments are excluded. |
| `browser_fetch` | Opens an absolute http(s) URL or a numbered organic result from the latest search. `browser` is honoured for both forms. A browser-native network error returns `ok: false` with structured `navigation` (`kind: "network-error"`, an error code and `httpStatus: null`) plus a diagnostic error-page screenshot. |
| `browser_view` | Continues a snapshot, returns a whole saved page that fits single-attachment limits, falls back to the first readable 1:1 tile with `captureFallback` when it is too large, crops a source-resolution region with optional zoom, or scrolls the live viewport. |
| `browser_find` | Finds text on the live page and returns a viewport screenshot with the match outlined in amber. The saved full-page original, cached metadata and continuation cursor stay intact, even when find wakes a hibernated tab. |
| `browser_tabs` | Lists, selects or closes logical tabs. Only the foreground tab has a native renderer; suspended tabs hold metadata and reopen by URL. |
| `browser_search_doctor` | Reports host version, installed browsers, capture policy, efficiency policy, memory, tabs and consent state. It does not launch a browser, ask for consent or send input. |

### Tabs, speed and memory

Warm searches take about 1.8–2.6 s in Firefox and 1.7–2.2 s in Edge; a short fetch takes 1.2–1.7 s. The first cold Firefox request or the first one after hibernation takes about 3.3–3.9 s. Capture quality and the 2048 px policy are unchanged: fixed host sleeps were replaced with readiness checks, and opening a result no longer blocks on a synchronous UIA Invoke. Details and measurements are in the [technical notes](plugins/browser-search/docs/DETAIL.md#request-latency-where-the-time-goes).

Browser Search keeps **one live native tab**. `browser_search` updates the `search` tab; `browser_fetch` opens a foreground `page-N` and leaves earlier tabs suspended without renderers. At most 8 logical tabs are kept by default (LRU suspended tabs are evicted). Read-only views of the saved original (continuation, region, `full_page:true`) work without a live browser. Links and results come only from the active page `Document`: warm Firefox can keep old page documents as offscreen UIA nodes, and they are never mixed into the new page or its `tab.resultCount`. See [Tabs](plugins/browser-search/README.md#tabs).

After **30 seconds without live browser work** the private browser's whole process tree is released (about 0.9–1.1 GB on the local test page, more on Google), while the saved screenshot, results and logical tabs remain. Diagnostics and offline image reads do not keep it alive. Waking the same tab with `browser_find` or scrolling releases only the old process: the saved original, cached metadata and continuation cursor stay intact. A memory budget (2048 MB private bytes by default) releases the browser right after a response that exceeds it. The `efficiency.hibernatedSinceLastRequest` diagnostic is true after a release and clears on the next successful live browser request. Tune with `DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS`, `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB` and `DSH_BROWSER_SEARCH_MAX_TABS`; see [Memory and hibernation](plugins/browser-search/README.md#memory-and-hibernation).

Slow responses and native full-page rendering are allowed to use a 90-second request budget instead of failing after a few seconds. If Firefox's native preview still does not appear, the capture is retried once in a fresh private browser. `browser_fetch({result:N})` remembers the latest search's numbered result URLs, so a browser reset or hibernation does not turn a retry into "Search result #N is not available".

## How screenshots are made

The full-page image is produced and saved by the browser itself:

- Firefox uses its built-in Screenshot command: Save full page, then Download. The file is PNG.
- Microsoft Edge uses Settings and more, Screenshot, Capture full page, then Save. The file is JPEG.

The native host operates those controls through Windows UI Automation, waits for the saved file to settle and verifies its format and dimensions. It moves the file into its temporary folder without re-encoding it. Crops, zoomed regions and continuation tiles are rendered from that saved original.

The plugin does not stitch viewport captures. It does not use CDP or DevTools, extensions, injected page scripts, a headless browser, virtual machines, virtual display drivers or the clipboard.

## Limitations

- Windows only.
- Very large pages are limited by what the installed browser's capture command can save. In a local 3000 CSS px wide fixture at 130% scale, Firefox saved the full width as a 3913x1173 PNG, while Edge saved a JPEG only 1277 px wide, the width of the viewport.
- A tall original may be scaled down when DSH displays it as one attachment. The saved file itself is unchanged and remains available for source-pixel crops through `browser_view`.
- Page content and search results change over time. The plugin does not bypass captchas, paywalls, sign-in prompts or other anti-bot measures.

## Development

The native host is a single C# file compiled with the .NET Framework 4.x compiler included with Windows. The DSH side is plain ESM with no runtime dependencies. Disable the plugin before rebuilding: Windows locks a loaded executable.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1

node tests/client-model.mjs
node tests/tabs-and-efficiency.mjs
node tests/consent-and-tools.mjs
node tests/result-recovery.mjs
node tests/live-regressions.mjs
```

`tests/client-model.mjs` contains fast checks of the client view and needs neither browsers nor a GUI. `tests/tabs-and-efficiency.mjs` is a deterministic offline test with local pages, real Firefox and an OS process-table check; it covers logical tabs, LRU eviction, idle and memory-budget hibernation, offline screenshot reads, process cleanup, the diagnostic hibernation flag, waking a hibernated tab with `browser_find` or scrolling without losing its saved original, cached metadata or continuation cursor, and a forced native full-page timeout that must return a readable live viewport with `captureFallback` instead of a failed tool call. `tests/consent-and-tools.mjs` is an integration test that launches real Firefox and Edge, so it needs Windows, both browsers and network access. It uses a temporary `DSH_HOME`, a mock consent card and a mock attachment store, and never touches the real consent file. It covers granting, denying and revoking consent, the automatic size limit, continuation tiles, region and zoom reads, opening a numbered search result, a delayed page response, text search on a live page, explicit full-page captures and tab listing. Since the test visits live Google and Wikipedia pages, layout or network changes can break its assertions. `tests/result-recovery.mjs` drives the native host directly and checks slow-page capture plus reopening numbered results after the host closes its browser; it needs Windows, installed Firefox and network access for the live search. `tests/live-regressions.mjs` uses the registered tools with live Google in both real browsers to cover organic-only numbering (`Read more`, AI citations, sitelinks and related questions excluded), matching a numbered result's opened host to its title, warm Firefox metadata isolation (`results`, `links`, `tab.resultCount`), browser forwarding for `browser_fetch({result:N, browser})`, structured network errors, and a huge Firefox `full_page: true` request that must return a readable 1445x2048 tile at 1:1 with `captureFallback`, never a downscaled thumbnail; its unchanged original is then checked through a source-resolution `region`, a second `full_page` fallback and the next continuation tile. Its live ranking assertions accept any structurally valid visible organic rows because Google order changes between runs.

Architecture and implementation notes are in [plugins/browser-search/docs/DETAIL.md](plugins/browser-search/docs/DETAIL.md) (Russian translation: [DETAIL.ru.md](plugins/browser-search/docs/DETAIL.ru.md)). The package page copy is in [plugins/browser-search/README.md](plugins/browser-search/README.md), also available in [Russian](plugins/browser-search/README.ru.md).

## Maintainers

- [2kiss](https://github.com/2kiss)

## Contributing

Questions, bug reports and feature requests belong in [GitHub Issues](https://github.com/2kiss/dsh-browser-search/issues). Pull requests against `main` are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for reporting requirements, development setup and the checks a change should pass. Participation is covered by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

MIT. Copyright (c) 2026 2kiss. See [LICENSE](LICENSE) for the full text.
