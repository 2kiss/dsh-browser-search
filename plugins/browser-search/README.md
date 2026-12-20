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
- With `full_page: true`, the whole saved page is returned in one image when it fits the single-attachment limits (16,000,000 source pixels, 8192 px per side and 32 MiB), even if it is larger than 2048 px. If the native original exceeds a limit, the host does not shrink it into an unreadable thumbnail. It returns the first readable 2048x2048 px tile at 1:1 pixels, sets `captureFallback: { used: true, kind: "bounded-preview", reason, ... }`, and keeps the unchanged original on disk for source-resolution `region` and continuation reads.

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

With `full_page: true`, search or fetch requests the whole native capture upfront. After a bounded snapshot, `browser_view({ full_page: true })` returns the whole saved original, including parts already shown, and clears the continuation queue. Originals within the single-attachment limits are returned byte-for-byte. If a native original exceeds 16,000,000 source pixels, 8192 px per side or 32 MiB, the host never creates an unreadable thumbnail: it returns the first readable bounded tile at 1:1 pixels with `selection: "bounded-fallback"`, `snapshot: true`, `fullPage: false` and top-level `captureFallback: { used: true, kind: "bounded-preview", reason, originalWidth, originalHeight, originalBytes, originalFormat, maxPixels, maxDimension, maxBytes, message }`. The saved original is untouched, `nextSlice` points at the next unseen tile, and `browser_view({ continuation: true })` or `region` reads it at source resolution. A tall whole image can be large and displays may scale it down; if its entire content matters, request readable tiles or regions instead. `full_page: false` requests a viewport screenshot with the browser window frame.

`browser_view({})` without arguments returns the saved page whole only if it fits within 2048 px. For a larger page it returns only the top tile. The `region` parameter (`x_percent`, `y_percent`, `width_percent`, `height_percent`) selects any rectangle of the saved image; `zoom` from 1 to 4 enlarges its existing pixels. `scroll` and `pages` move the live viewport.

### Tools

| Tool | Purpose |
| --- | --- |
| `browser_search` | Searches Google in installed Firefox or Edge. Returns a screenshot and numbered **organic** web results in visible order, including results below the visible area. AI-overview citations, `Read more`, translate controls, sitelinks and related-question fragments are excluded, so the numbers match the visible organic blocks. |
| `browser_fetch` | Opens an absolute http(s) URL or a numbered organic result from the latest search. The `browser` argument is honoured for both `url` and `result`. A browser-native network error returns `ok: false` with a structured `navigation` object (`ok: false`, `kind: "network-error"`, `error` code, `httpStatus: null`) and a diagnostic error-page screenshot. |
| `browser_view` | Continues a snapshot, returns a whole original within single-attachment limits, falls back to the first readable 1:1 tile with `captureFallback` when it is too large, crops a source-resolution region with optional zoom, or scrolls the live viewport. |
| `browser_find` | Finds text on the live page, scrolls to the match and outlines it in amber on a viewport screenshot. The saved full-page original, cached metadata and continuation cursor are not changed, including when find wakes a hibernated tab. |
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
- After hibernation **the saved original, results, continuation cursor and tabs stay available**. `browser_view` continuation, region, `full_page:true` and saved-page preview read from disk in 30–40 ms and **do not start the browser**. `browser_find`, scrolling, selecting a hibernated tab, a new search or fetch start it again; `find`/scroll restore the active tab's URL and keep that tab's saved original, cached metadata and cursor intact. `efficiency.hibernatedSinceLastRequest` is true after a release and clears after the next successful live browser request; read-only and diagnostic calls do not clear it.
- **Memory budget** defaults to 2048 MB of private bytes for host plus browser tree. If a completed request exceeds it, the full response is still sent, then the browser is released immediately (`reason: "memory-budget"`). Capture is never interrupted for this check.
- **Process tree** is assigned to a Job Object with `KILL_ON_JOB_CLOSE` before resuming. On close the host sends a graceful `WM_CLOSE`, then terminates the job, so renderer/GPU/utility children are not orphaned. Derived PNGs and stale downloads are removed after delivery; the original remains until the next capture or close.

Settings are read at host start (DSH start):

| Variable | Default | Effect |
| --- | --- | --- |
| `DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS` | `30000` | Idle delay before hibernation. `0` closes after every response; `-1` disables the idle timer (budget remains). |
| `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB` | `2048` | Private-byte threshold checked after a response. `0` disables it. |
| `DSH_BROWSER_SEARCH_MAX_TABS` | `8` | Logical tab limit, 2–64. |
| `DSH_BROWSER_SEARCH_FIREFOX_PREVIEW_TIMEOUT_MS` | `45000` | How long one Firefox attempt may wait for its native Screenshot preview before retrying or returning the readable viewport fallback. Range 1–60000. |
| `DSH_BROWSER_SEARCH_WHOLE_IMAGE_MAX_PIXELS` | `16000000` | Whole-page originals above this source-pixel count get a readable bounded-tile fallback; the original is untouched. Range 100,000–1,000,000,000. |

For 8 GB, start with `DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS=10000` and `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB=900`: the browser releases almost immediately after a response, and the next request is cold (usually 2–4 s). On 16 GB keep the defaults: the browser stays warm through a burst and returns memory to the system after half a minute of idle.

## How capture works

The full-page screenshot is made by the browser itself:

- Firefox uses its built-in Screenshot command: Screenshot, then Save full page, then Download. The result is PNG.
- Microsoft Edge uses Settings and more, then Screenshot, then Capture full page, then Save. The result is JPEG.

The private Firefox profile sets `alerts.useSystemBackend=false` and the Windows notification-server fallback to false. Firefox's own Screenshot warning about a cropped oversized capture therefore stays in-process on the hidden desktop and is never sent to the user's Windows notification center. The native host operates these controls through Windows UI Automation, waits for the file to finish writing and checks its format and dimensions. The file is then moved into the temporary folder without re-encoding. Tiles, regions and zoomed regions are drawn from that saved file; nothing is downscaled for attachment. A whole-page original above the single-attachment limits stays on disk unchanged and the tool returns a readable 1:1 bounded tile with `captureFallback` instead. If the browser's native full-page renderer still fails after one fresh-browser retry, the host reopens the URL and returns a readable live viewport screenshot with `captureFallback: { used: true, kind: "live-viewport", reason: "native-capture-failed", nativeError }`; the call stays `ok: true` and does not produce a failed-tool notification. Nothing is stitched from viewport screenshots.

Firefox navigations and real search results are awaited before Screenshot is invoked instead of sleeping a fixed time; a request may take up to 90 seconds when a page is slow or its native preview takes long to render. If the preview still does not appear, the capture is retried once in a fresh private browser. Numbered result URLs from the latest search are kept outside that browser, so `browser_fetch({result:N})` can still reopen a result after a reset or hibernation.

The plugin does not use CDP or DevTools, extensions, injected page scripts, headless mode, virtual machines, virtual display drivers or the clipboard.

## Limitations

Browsers impose their own limits on very large pages. In a local 3000 CSS px wide fixture at 130% scale, Firefox saved a 3913x1173 PNG across the full width, while Edge saved a JPEG only 1277 px wide, the visual viewport width. The plugin works with the file the browser actually produced; in local probes Firefox's native output reached 1445x32765 px for a very tall simple page. Larger requested heights were capped by Firefox, not by this host. When Firefox cannot finish its own huge preview in time, the 45-second preview window is followed by a fresh retry and then the readable viewport fallback. When a produced original exceeds the single-attachment limits, the tool returns a readable bounded tile and records `captureFallback` instead of attaching a tiny downscaled page or failing the call. The saved original remains available for source-pixel `region` and continuation reads until the next navigation or capture.

Tall originals may be scaled down by DSH when displayed as one attachment; the saved file stays available for source-pixel reads through `browser_view`. Page markup and search results change over time, and the plugin does not bypass captchas, paywalls, sign-in prompts or other anti-bot measures. Only installed Firefox and Microsoft Edge are supported and tested.

## Development

The native host is a single C# file built with the .NET Framework 4.x compiler included with Windows. The DSH side is plain ESM and needs no runtime dependencies. Disable the plugin before rebuilding, because Windows locks a loaded executable.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1

node tests/client-model.mjs
node tests/tabs-and-efficiency.mjs
node tests/consent-and-tools.mjs
node tests/result-recovery.mjs
node tests/live-regressions.mjs
```

`tests/client-model.mjs` contains fast checks of the client view and needs no browsers or GUI. `tests/tabs-and-efficiency.mjs` is a deterministic offline test with local pages, real Firefox and an OS process-table check. It covers the tab registry, select/close, LRU eviction, idle and memory-budget hibernation, reading a saved screenshot without waking the browser, the diagnostic hibernation flag, waking the same tab with `browser_find` or scrolling without losing its original, cached metadata or continuation cursor, and a forced native full-page preview timeout that must return a readable live viewport with `captureFallback.kind: "live-viewport"` instead of a failed tool call; it also checks the absence of orphan processes. `tests/consent-and-tools.mjs` is an integration test with real Firefox and Edge. It needs Windows, both browsers and network access. It uses a temporary `DSH_HOME`, a mock consent card and a mock attachment store, and does not touch the real user consent file. It covers granting, refusing and revoking consent, the automatic size limit, continuation, region and zoom reads, opening a numbered search result, a delayed page response, text search on a live page, explicit full-page captures and tab listing after search and result opening. The pages are live, so results depend on Google and Wikipedia markup and on network availability. `tests/result-recovery.mjs` drives the native host directly and checks slow-page capture plus reopening numbered results after a browser reset; it needs Windows, installed Firefox and network access for one live search. `tests/live-regressions.mjs` uses the registered tools against live Google in both real browsers and checks: organic numbering and exclusion of AI citations/Read more/sitelinks/related questions; opening a numbered result lands on the site printed in that title; warm Firefox navigation leaves no old Google results, links or tab result count on the new page; `browser_fetch({result:N, browser})` honours the requested browser even when another is active; native network errors return structured navigation failures; and a very tall Firefox `full_page: true` request with a lowered whole-image pixel limit returns a readable 1445x2048 tile at 1:1 with `captureFallback.kind: "bounded-preview"` instead of a downscaled thumbnail or a failed call. The test then checks the unchanged 1445x16017 original through source-resolution `region`, a second `full_page` fallback tile and the next continuation tile. It uses a temporary `DSH_HOME`, mock consent and mock attachment store.

Implementation notes: [docs/DETAIL.md](docs/DETAIL.md) (Russian: [docs/DETAIL.ru.md](docs/DETAIL.ru.md)).

## Contributing

Questions and bug reports belong in [GitHub Issues](https://github.com/2kiss/dsh-browser-search/issues). Pull requests are accepted against `main`. Read [CONTRIBUTING.md](https://github.com/2kiss/dsh-browser-search/blob/main/CONTRIBUTING.md) for reporting requirements, development setup and the checks a change should pass. Participation is covered by [CODE_OF_CONDUCT.md](https://github.com/2kiss/dsh-browser-search/blob/main/CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](https://github.com/2kiss/dsh-browser-search/blob/main/SECURITY.md).

## License

MIT. Copyright (c) 2026 2kiss. See [LICENSE](https://github.com/2kiss/dsh-browser-search/blob/main/LICENSE) for the full text.
