# Browser Search for DSH

Google search and page screenshots for DeepSeek Harness on Windows, in installed Firefox or Microsoft Edge.

Browser Search opens Google or a given address in an installed Firefox or Microsoft Edge and returns screenshots and search results to the model. The browser runs on a separate hidden Windows desktop with a temporary profile, so the user's focus and clipboard stay untouched.

Source version: `0.3.0-alpha.7`. Requirements: Windows, DSH `0.3.0-rc.4` or newer, and Firefox and/or Microsoft Edge installed. Russian translation: [README.ru.md](README.ru.md).

## Table of Contents

- [Security](#security)
- [Install](#install)
- [Usage](#usage)
- [How capture works](#how-capture-works)
- [Limitations](#limitations)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Security

The first browser call shows a DSH consent card. The browser does not start without the Allow choice, and a subagent cannot grant consent. The decision is stored in `%DSH_HOME%\browser-search\consent.json`; deleting that file revokes it. A refusal writes nothing. The current consent card text is in Russian.

The browser uses its own temporary profile without the user's sign-ins, history or extensions. It runs on a non-displayed desktop inside `WinSta0` and does not use the user's desktop focus or clipboard. When the plugin is disabled or DSH closes, the host and browser stop and the temporary folder is removed. The model sees screenshots of the pages that were opened. Report vulnerabilities as described in [SECURITY.md](https://github.com/2kiss/dsh-browser-search/blob/main/SECURITY.md).

## Install

The package includes the prebuilt `native/BrowserSearchHost.exe`; users do not need a C# compiler. Published archives are on the [Releases](https://github.com/2kiss/dsh-browser-search/releases) page. The latest published prerelease, `v0.3.0-alpha.4`, predates the bounded snapshots described here. Current `main` is `0.3.0-alpha.7`. To package the current source, run this in the repository:

```powershell
Set-Location plugins/browser-search
npm pack
```

Then install the resulting `.tgz`:

1. In DSH Desktop open Plugins, then Installed, then Add plugin.
2. Enter the absolute path to the `.tgz` or a release asset URL and confirm Install.
3. Keep Browser Search enabled and start a normal root-session chat. For example: "Открой https://example.com и покажи страницу."
4. On the first browser call choose Allow in the consent card. The first launch can take a few tens of seconds.

## Usage

### Default capture and the 2048 px limit

`browser_search` and `browser_fetch` ask the browser to save its own full-page screenshot. The result depends on the size of that file:

- If width and height are at most 2048 px, the whole file is returned: PNG from Firefox or JPEG from Edge.
- If either side is larger than 2048 px, the default result is one tile: a PNG of at most 2048x2048 px cut from the top-left corner at 1:1 pixels. Its first line is `Browser snapshot (not the full page)`. The text then gives the full page size, the pixel range shown and the command for the next part.
- With `full_page: true`, the whole saved page is returned in one image, even if it is larger than 2048 px.

The saved original stays in the temporary folder while this browser session is open. Tiles and regions are cut from that file; they are not assembled from separate viewport screenshots.

```js
browser_search({ query: "web browser standards" })
browser_fetch({ url: "https://example.com/" })
```

### Continuation

```js
browser_view({ continuation: true })
```

Each call returns the next unseen tile of the same saved page, up to 2048x2048 px. Tiles are ordered left to right, then top to bottom. Earlier tiles are not repeated and the browser does not capture the page again. After the last tile the result says that the saved page has been delivered in full. Calling `continuation` again returns an error. The final tile may be smaller than 2048 px.

### Whole-page capture

```js
browser_search({ query: "web browser", full_page: true })
browser_fetch({ url: "https://en.wikipedia.org/wiki/Web_browser", full_page: true })
browser_view({ full_page: true })
```

With `full_page: true`, search or fetch requests the whole native capture upfront. After a bounded snapshot, `browser_view({ full_page: true })` returns the whole saved original, including parts already shown, and clears the continuation queue. A tall image can be large, and DSH may scale it down for display. It is best requested when the page size is already known. `full_page: false` requests a viewport screenshot with the browser window frame.

`browser_view({})` without arguments returns the saved page whole only if it fits within 2048 px. For a larger page it returns only the top tile. The `region` parameter (`x_percent`, `y_percent`, `width_percent`, `height_percent`) selects any rectangle of the saved image; `zoom` from 1 to 4 enlarges its existing pixels. `scroll` and `pages` move the live viewport.

### Tools

| Tool | Purpose |
| --- | --- |
| `browser_search` | Searches Google in installed Firefox or Edge. Returns a screenshot and numbered results from the browser accessibility tree, including results below the visible area. |
| `browser_fetch` | Opens an absolute http(s) URL or a numbered result from the latest search. |
| `browser_view` | Continues a snapshot, returns the whole saved original, crops a region with optional zoom, or scrolls the live viewport. |
| `browser_find` | Finds text on the live page, scrolls to the match and outlines it in amber on a viewport screenshot. The saved full-page original is not changed. |
| `browser_tabs` | Manages logical tabs: `list` shows ids, titles, URLs, states and memory; `select` brings a tab forward and returns a fresh screenshot; `close` removes a tab. Listing and closing a suspended tab start no browser. |
| `browser_search_doctor` | Reports host version, installed browsers, capture policy, efficiency policy, memory, tabs and consent state. It does not launch a browser, request consent or send input. |

Without an explicit browser choice, the plugin keeps the current browser, including after hibernation. On first launch it uses Firefox if installed, otherwise Microsoft Edge. Only Windows is supported.

### Speed without reducing results

A warm Firefox search now takes about **1.8–2.6 s** and a warm Edge search **1.7–2.2 s**; a short page fetch takes 1.2–1.7 s. In `0.3.0-alpha.6` warm Firefox search took 3.8–4.3 s because of fixed 2200 ms post-search and 1050 ms post-navigation sleeps. `alpha.7` replaces them with observed readiness: document load, appearing and stabilising result links, and for an opened result a real destination title. Slow pages are still awaited; the 90 s budget and one capture retry remain. The first request with a cold Firefox profile takes about 3.3–3.9 s, Edge usually 2–2.7 s. The first Firefox request after hibernation also takes 3.3–3.9 s, Edge about 2 s.

Typing in your own Firefox shows the first results in roughly half a second; the tool additionally has to run the isolated browser when cold, load the full page, make the browser save a complete native screenshot, read accessibility results and deliver the attachment. Result count, format, resolution, the 2048 px limit, continuation, regions, zoom and `full_page` are not reduced. Measurements and stages are in [technical notes](docs/DETAIL.md#request-latency-where-the-time-goes).

### Tabs

The plugin uses **one live native tab** plus any number of suspended logical tabs. Only the foreground tab has a browser renderer. Others keep only id, title, URL, role, result count and last-use time in host memory — no processes and almost no RAM.

```js
browser_search({ query: "web standards" })       // search becomes live
browser_fetch({ result: 1 })                     // new page-1 live; search suspended
browser_tabs({ action: "list" })                 // ids, state, memory; starts no browser
browser_tabs({ action: "select", tab: "search" }) // return to search; page-1 suspended
browser_tabs({ action: "close", tab: "page-1" })
```

`search` is refreshed by a new search. Each `browser_fetch` creates a new `page-N`; opening a numbered result leaves the search tab in the list. Selecting a suspended or hibernated tab reopens its saved URL and loads it again; this is not instant restoration of the old DOM. Closing a suspended tab is metadata-only. Closing the foreground tab closes the private browser and selects the next tab as hibernated. Up to **8** logical tabs are kept by default; overflow evicts the least recently used suspended tab. Set `DSH_BROWSER_SEARCH_MAX_TABS` (2–64) to change capacity. Tabs and cached results last until the host/plugin restarts.

### Memory and hibernation

One live Firefox on Google is 10–15 processes, measured at about 1.35–1.55 GB private bytes (1.5–1.8 GB summed working set, which counts shared pages repeatedly). Edge uses less, roughly 0.75–1.3 GB private bytes depending on the page. Logical tabs do not multiply those processes, but one live browser is still heavy for 8–16 GB, so:

- **After 30 seconds without real browser work** (default) the host closes the whole process tree. `ping`, `browser_search_doctor`, `browser_tabs list`, closing a suspended tab and reading a saved screenshot do not extend the timer. The test released 10 processes, about 1.1 GB working set and 0.9 GB private bytes; only the host remained (~25–55 MB).
- After hibernation **the saved original, results, continuation cursor and tabs stay available**. `browser_view` continuation, region, `full_page:true` and saved-page preview read from disk in 30–40 ms and **do not start the browser**. `browser_find`, scrolling, selecting a hibernated tab, a new search or fetch start it again; `find`/scroll restore the active tab's URL.
- **Memory budget** defaults to 2048 MB of private bytes for host plus browser tree. If a completed request exceeds it, the full response is still sent, then the browser is released immediately (`reason: "memory-budget"`). Capture is never interrupted for this check.
- **Process tree** is assigned to a Job Object with `KILL_ON_JOB_CLOSE` before resuming. On close the host sends a graceful `WM_CLOSE`, then terminates the job, so renderer/GPU/utility children are not orphaned. Derived PNGs and stale downloads are removed after delivery; the original remains until the next capture or close.

Settings are read at host start (DSH start):

| Variable | Default | Effect |
| --- | --- | --- |
| `DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS` | `30000` | Idle delay before hibernation. `0` closes after every response; `-1` disables the idle timer (budget remains). |
| `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB` | `2048` | Private-byte threshold checked after a response. `0` disables it. |
| `DSH_BROWSER_SEARCH_MAX_TABS` | `8` | Logical tab limit, 2–64. |

For 8 GB, start with `DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS=10000` and `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB=900`: the browser releases almost immediately after a response, and the next request is cold (usually 2–4 s). On 16 GB keep the defaults: the browser stays warm through a burst and returns memory to the system after half a minute of idle.

## How capture works

The full-page screenshot is made by the browser itself:

- Firefox uses its built-in Screenshot command: Screenshot, then Save full page, then Download. The result is PNG.
- Microsoft Edge uses Settings and more, then Screenshot, then Capture full page, then Save. The result is JPEG.

The native host operates these controls through Windows UI Automation, waits for the file to finish writing and checks its format and dimensions. The file is then moved into the temporary folder without re-encoding. Tiles, regions and zoomed regions are drawn from that saved file. Nothing is stitched from viewport screenshots.

Firefox navigations and real search results are awaited before Screenshot is invoked instead of sleeping a fixed time; a request may take up to 90 seconds when a page is slow or its native preview takes long to render. If the preview still does not appear, the capture is retried once in a fresh private browser. Numbered result URLs from the latest search are kept outside that browser, so `browser_fetch({result:N})` can still reopen a result after a reset or hibernation.

The plugin does not use CDP or DevTools, extensions, injected page scripts, headless mode, virtual machines, virtual display drivers or the clipboard.

## Limitations

Browsers impose their own limits on very large pages. In a local 3000 CSS px wide fixture at 130% scale, Firefox saved a 3913x1173 PNG across the full width, while Edge saved a JPEG only 1277 px wide, the visual viewport width. The plugin works with the file the browser actually produced.

Tall originals may be scaled down by DSH when displayed as one attachment; the saved file stays available for source-pixel reads through `browser_view`. Page markup and search results change over time, and the plugin does not bypass captchas, paywalls, sign-in prompts or other anti-bot measures. Only installed Firefox and Microsoft Edge are supported and tested.

## Development

The native host is a single C# file built with the .NET Framework 4.x compiler included with Windows. The DSH side is plain ESM and needs no runtime dependencies. Disable the plugin before rebuilding, because Windows locks a loaded executable.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1

node tests/client-model.mjs
node tests/tabs-and-efficiency.mjs
node tests/consent-and-tools.mjs
node tests/result-recovery.mjs
```

`tests/client-model.mjs` contains fast checks of the client view and needs no browsers or GUI. `tests/tabs-and-efficiency.mjs` is a deterministic offline test with local pages, real Firefox and an OS process-table check. It covers the tab registry, select/close, LRU eviction, idle and memory-budget hibernation, reading a saved screenshot without waking the browser and absence of orphan processes; it takes about 35–45 seconds. `tests/consent-and-tools.mjs` is an integration test with real Firefox and Edge. It needs Windows, both browsers and network access. It uses a temporary `DSH_HOME`, a mock consent card and a mock attachment store, and does not touch the real user consent file. It covers granting, refusing and revoking consent, the automatic size limit, continuation, region and zoom reads, opening a numbered search result, a delayed page response, text search on a live page, explicit full-page captures and tab listing after search and result opening. The pages are live, so results depend on Google and Wikipedia markup and on network availability. `tests/result-recovery.mjs` drives the native host directly and checks slow-page capture plus reopening numbered results after a browser reset; it needs Windows, installed Firefox and network access for one live search.

Implementation notes: [docs/DETAIL.md](docs/DETAIL.md) (Russian: [docs/DETAIL.ru.md](docs/DETAIL.ru.md)).

## Contributing

Questions and bug reports belong in [GitHub Issues](https://github.com/2kiss/dsh-browser-search/issues). Pull requests are accepted against `main`. Read [CONTRIBUTING.md](https://github.com/2kiss/dsh-browser-search/blob/main/CONTRIBUTING.md) for reporting requirements, development setup and the checks a change should pass. Participation is covered by [CODE_OF_CONDUCT.md](https://github.com/2kiss/dsh-browser-search/blob/main/CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](https://github.com/2kiss/dsh-browser-search/blob/main/SECURITY.md).

## License

MIT. Copyright (c) 2026 2kiss. See [LICENSE](https://github.com/2kiss/dsh-browser-search/blob/main/LICENSE) for the full text.
