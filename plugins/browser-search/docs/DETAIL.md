# Browser Search: technical notes

Version `0.3.0-alpha.7`, Windows. This document describes capture, logical tabs, hibernation and what the tools return. Installation and usage are covered in the [package README](../README.md). Russian translation: [DETAIL.ru.md](DETAIL.ru.md).

## Automatic capture

`browser_search` and `browser_fetch` use automatic mode by default. The host keeps the original saved by the browser's built-in command, together with its dimensions, format and engine identifier. The model receives the whole original only when both width and height are at most 2048 px.

When the page is larger than 2048 px on either side, the host returns one bounded tile: the rectangle `(0, 0, min(width, 2048), min(height, 2048))` from the saved original, at 1:1 pixels, as a separate PNG. The `image` object then contains `snapshot: true`, `autoSnapshot: true`, `selection: "auto-snapshot"`, the full `pageWidth` and `pageHeight`, `regionPixels`, `snapshotReason: "saved-page-exceeds-2048px"`, `nextSlice` and `remainingTiles`. The result text starts with `Browser snapshot (not the full page)`, followed by the page dimensions, the pixel range shown and the command for continuation.

Explicit `full_page: true` in search or fetch requests the whole screenshot when it fits the single-attachment limits. A native whole-page original within 16,000,000 pixels, 8192 px per side and 32 MiB is returned unchanged with `selection: "explicit-full"`, `fullPage: true`, `browserNative: true` and no `snapshot` field. `full_page: false` requests a live viewport capture with the browser window frame. In `browser_view`, `full_page: true` returns the saved original in full, including parts already shown, and clears the continuation queue. The host never downscales a huge screenshot into an unreadable thumbnail. If the original exceeds any whole-attachment limit (check `WholeAttachmentOmittedInfo()`), search, fetch, the older full-page operation and `browser_view({full_page:true})` return the first readable bounded tile through `CaptureBoundedSnapshot("bounded-fallback", true)` instead. That image has `snapshot: true`, `autoSnapshot: false`, `fullPage: false`, `selection: "bounded-fallback"`, full source width at 1:1 pixels, the top 2048 px or the whole page if shorter, `pageWidth`, `pageHeight`, `regionPixels` and `nextSlice`, and the continuation cursor advances to the next unseen tile. The response has top-level `captureFallback: { used: true, kind: "bounded-preview", reason: "whole-image-pixel-limit" | "whole-image-dimension-limit" | "whole-image-byte-limit", message, requestedFullPage: true, originalWidth, originalHeight, originalBytes, originalFormat, maxPixels, maxDimension, maxBytes }`. The saved original stays at its original path for source-resolution `region` and continuation reads. No derivative file is made.

## Continuation queue

The cursor is stored in the native host as `nextContinuationX` and `nextContinuationY`, initially `-1`. After an automatic tile of a large page, the cursor points to the next tile. It is reset by a new search or navigation, closing the foreground tab, a new native capture stored for another page, and returning the whole original explicitly. Hibernation by idle timeout or memory budget, and waking the same tab for `browser_find` or scrolling, do not reset it: the saved original and cursor remain readable. A failed capture releases the browser process but does not erase an already saved original of that same tab.

`browser_view({ continuation: true })` takes the current coordinates, cuts `min(2048, width - x)` by `min(2048, height - y)` from the saved original, returns a PNG with `selection: "continuation"`, `snapshot: true` and `continuation: true`, and advances the cursor. Tiles are ordered row by row, left to right, then downward. For a page up to 2048 px wide they are `(0, 0)`, `(0, 2048)`, `(0, 4096)` and so on. For a page wider than 2048 px they are `(0, 0)`, `(2048, 0)`, then `(0, 2048)`, `(2048, 2048)` and so on. The final tile may be smaller than 2048 px in width or height.

Each result carries `regionPixels`, `pageWidth`, `pageHeight`, `nextSlice` (or `null`) and `remainingTiles`. While another tile exists, the text includes a line beginning `Next unseen part: browser_view({continuation: true})` with the exact pixel range. After the last tile it says `End of saved page: this was the final unseen tile`. Calling continuation again with no tiles left fails with `No unseen continuation tile remains`. Calls using `region`, `zoom` or `browser_find` do not move the cursor. `browser_view({})` with no arguments returns only the top bounded tile for a large page and never returns that page in full; if the queue is already empty, the result sets `allPartsAlreadyReturned: true` and reports that no unseen continuation remains.

No new capture is performed for `continuation`, `region` or `full_page: true`. All of them read the same `<temp>\shots\...-fullpage.png` or `.jpg` original, opened read-only. Tiles and regions are rectangular crops of the saved original, enlarged when `zoom` is present. An oversized `full_page` request gets its bounded-fallback tile from that same original. These read-only operations, including `browser_view({})` for a saved page, never contact a live browser: they use the file, cursor and cached metadata even after hibernation. `browser_find` and scrolling may wake a hibernated browser, but restoring the same tab only releases or restarts the process; it does not clear the saved original, cursor or cached page metadata.

## Firefox: built-in Screenshot

1. In the temporary Firefox profile, `user.js` sets `browser.screenshots.folderList=2` and `browser.screenshots.dir=<temp>\shots\firefox-native`. `browser.uiCustomization.state` places the built-in `screenshot-button` immediately after the address bar, because by default it lives in the toolbar customization palette. The same file disables the first-run screen and telemetry, and sets `alerts.useSystemBackend=false` plus `alerts.useSystemBackend.windows.notificationserver.enabled=false`. Firefox's Screenshot code posts a Windows toast with AUMID `FirefoxToast-308046B0AF4A39CB` when its native full-page canvas is cropped because the selected area exceeds its limit (about 32,700 px on the longest side or 124,900,000 px^2). Because the private profile still uses the user's Windows notification service, that warning used to appear on the real desktop as the Russian/English message "Your screenshot was cropped because it was too big", even though the browser runs on a hidden desktop. Keeping alerts in-process prevents every such Firefox warning from reaching the user's notification center. This was verified against the Windows notification database: a 30000 CSS px tall capture with the new profile added no `FirefoxToast-*` record, and the test asserts both preferences in the generated `user.js`.
2. The host finds the element with `AutomationId=screenshot-button` through UI Automation and invokes `InvokePattern.Invoke`. The built-in Screenshot panel opens.
3. The host waits for the enabled `AutomationId=full-page` button (Save full page, or its localized label) and invokes it. Firefox renders the full page image and opens its preview.
4. The preview is ready when it shows a row of four enabled, visible `moz-button` controls sharing `AutomationId=main-button`: retry, cancel, copy and download. The host picks the rightmost button in a row that has at least three buttons of equal height, so the interface language does not matter.
5. `InvokePattern.Invoke` on the download button starts saving. The file appears in the folder from `browser.screenshots.dir`. The host waits until its size stops changing, opens it exclusively, checks the PNG signature and dimensions through `System.Drawing.Image`, then moves it to `<temp>\shots\...-fullpage.png` without re-encoding. The clipboard is not used.

Before opening Screenshot, the host waits until a Firefox navigation is settled. It polls the toolbar `AutomationId=reload-button` through UI Automation: the button is absent or disabled while a page is loading and becomes enabled when the new document is ready. The browser's title is not used for this check because different pages can share a title and slow pages can keep a placeholder title for many seconds. This readiness wait matters most after `browser_fetch({result:N})` clicks a search result: invoking Screenshot while the destination is still loading can leave Firefox's panel without the preview action row. Previously the host then slept an extra 1050 ms, and a search slept another 2200 ms. In `0.3.0-alpha.7` those fixed pauses are replaced by observed readiness; see "Request latency". If the preview does not appear within 15 seconds, the attempt is treated as failed.

The profile also sets `browser.download.alwaysOpenPanel=false` and `browser.download.panel.shown=true`. Without them the built-in Screenshot opens the downloads panel; the first time it appears even with `alwaysOpenPanel=false` while `panel.shown=false`. An open panel interferes with the next Enter in the address bar: with no visible windows, Windows plays the system error sound. With these settings the panel does not appear.

For very large areas Firefox may call `drawSnapshot` in chunks while building its own canvas. That is an implementation detail of the browser's built-in command. The plugin host receives only the final file; it does not scroll the page for the capture and does not join rows. In local height probes the same simple fixture produced 1445x16017, 1445x26452 and then 1445x32765 px PNGs for CSS heights of 12000, 20000 and 30000 px; larger requested heights stayed at 1445x32765. A concrete Firefox output of 1445x32765 is about 47.3 million pixels and exceeds both the 16-million-pixel and 8192-px whole-attachment limits. The host still saves that native original without transcoding, but a whole-page tool result returns the first readable bounded tile with `captureFallback` instead of attaching a huge unreadable image. Normal whole originals within those limits, such as 1445x7836, are delivered unchanged. If Firefox cannot finish its own preview on a very large or complex page, the preview wait is now 45 seconds by default instead of 15; a fresh-browser retry follows, and if that also fails `DescribeFallbackAfterCaptureFailure()` reopens the URL and returns a readable live viewport with `captureFallback.kind: "live-viewport"`.

## Microsoft Edge: built-in Web capture

1. The temporary Edge profile is stored in `<temp>\profiles\edge`. Before launch the host writes `download.default_directory` and `savefile.default_directory` in `Default\Preferences` to `<temp>\shots\edge-native` and sets `download.prompt_for_download=false`. The user's Downloads folder is not used.
2. Edge runs with `--lang=en-US`. The host expands the built-in menu button `AutomationId=view_1011` through `ExpandCollapsePattern.Expand`, finds the `MenuItem` named `Screenshot` and invokes `InvokePattern.Invoke`.
3. In the Web capture toolbar the host selects the `Capture full page` radio button by name or by `AutomationId=view_52561` through `SelectionItemPattern.Select`.
4. Edge builds the full capture and opens the Web capture editor. The host waits for the enabled `AutomationId=save_button_id` button. On a long article this takes several seconds.
5. The host clicks Save. Edge saves a JPEG into the folder from its profile. The host waits for a stable file, checks the JPEG signature and dimensions and moves the file to `<temp>\shots\...-fullpage.jpg` without re-encoding.
6. The host then invokes `AutomationId=close_button_id` and waits for the editor to close. The same Edge instance can now be used for the next navigation or search.

Width limit: on a local page with `width: 3000px`, Web capture saved a JPEG only 1277 px wide, the width of the visible area. On ordinary vertical pages Edge saves the full document height. Width and height of every original are checked the same way. UI Automation timeouts and retries are expressed in milliseconds in the host. A request has a 90-second budget so cold starts, slow responses and native full-page rendering can finish; ordinary captures still complete in a few seconds. On a failure or timeout the native host closes the private browser instance so the next call does not run into a stuck editor.

## Request latency: where the time goes

Interactive Firefox may paint the first Google results in under half a second after typing. That is time to first paint in the user's own browser, not the round trip of Browser Search. A `browser_search` call also includes starting or waking the isolated browser instance when it is not warm, network and document loading, native full-page capture and validation, cropping, reading the accessibility tree and delivering an attachment to DSH. The 2–3 second target therefore applies to a warm tool call; the first cold start and the first call after hibernation depend on the network and browser startup.

In `0.3.0-alpha.6` a warm Firefox search took about 4.0–4.3 s and the first cold search took 5.7–5.8 s. Most of that was not browser rendering but fixed host sleeps: 2200 ms after a search and 1050 ms after a navigation. `0.3.0-alpha.7` replaces them with observable readiness:

- **Search.** After the document-load wait, the host reads result links from the accessibility tree and waits until there are at least three and their count has not changed for 160 ms. This normally takes 0.2–0.4 s instead of 2.2 s. Unknown markup, a captcha or absent result links fall back to the former 2200 ms upper bound; a page with no results stops after 450 ms of stable zero. The search itself is unchanged: ordinary Google, the same result rows and a native browser screenshot.
- **Navigation.** After the document is ready the host allows 250 ms for paint instead of 1050 ms. Slow pages are still awaited: Firefox's Reload check and Edge's stable-title check are bounded at 15 s and 9 s per navigation, and the overall request budget remains 90 s.
- **Opening `browser_fetch({result:N})`.** A synchronous `InvokePattern.Invoke` could block the host thread for 2–3 s while the browser started navigating. Invoke now runs on a UIA worker while the host concurrently waits for a real destination title and the Reload cycle. Placeholder titles `Mozilla Firefox`, `Microsoft Edge`, `New Tab` and `Untitled - …` are not considered a ready document. If a site does not answer, the wait is capped at 3.5 s for Firefox and 3 s for Edge, after which capture proceeds as before.
- **Metadata reading.** Earlier `Links` and `Results` walked every hyperlink in the window twice through UI Automation and selected results only by the Google `/goto` URL shape. The host now locates the active `Document` once, walks its hyperlinks once and reads both fields from that document only. Result rows are the title anchors of organic result containers, not every Google redirect link. Repeated saved `browser_view` reads use the cached lists instead of scanning the page.
- **Warm browser.** One instance and one live tab are reused within a burst. Switching browsers, closing the foreground tab, idling past the timeout or exceeding the memory budget closes the process tree; the next request starts it again.

Measurements on one machine (Windows, Firefox 162.0.1, Edge 159.0.4402.55, live Google, Wikipedia, example.com and MDN, 20 December 2026). Times are rounded and are not a guaranteed SLA: network and page markup vary.

| Operation | `alpha.6`, Firefox | `alpha.7`, Firefox, warm | `alpha.7`, Edge, warm |
| --- | --- | --- | --- |
| First cold `browser_search` | 5.7–5.8 s | 3.3–3.9 s | 2.0–2.7 s |
| Repeated `browser_search` | 3.8–4.3 s | 1.8–2.6 s | 1.7–2.2 s |
| `browser_fetch` of a short page | 2.3–2.4 s | 1.5–1.7 s | 1.2–1.3 s |
| `browser_fetch` of a tall article | 3.3–3.5 s | 2.2–2.6 s | 2.0–2.6 s |
| Opening result #1 | 4.9–5.3 s | 2.4–2.7 s when the destination answers | depends on the site |

In one final integration run, 20 tool calls succeeded. The slowest was the deliberately delayed local fixture (2.5 s response time) at 3.84 s; every other call fit in 3.03 s, with warm searches and fetches at 1.2–2.6 s. The first search in the cold profile took 3.58 s. In another run the first Google result led to an external site that did not answer in time; such a navigation takes longer and returns a placeholder-titled page, just as in `alpha.6`. The first Firefox request after hibernation takes about 3.3–3.9 s and Edge about 2 s: that is the price of releasing memory while idle.

Native widths, formats, the 2048 px limit, continuation, regions, zoom, `browser_find` and `full_page: true` are unchanged. `tests/consent-and-tools.mjs` still checks native dimensions and signatures for Firefox and Edge, result rows, gap-free tiles and the page delayed by 2.5 s.

## Tab system

Browser Search tabs are **logical** tabs. This is a deliberate memory trade-off: every real browser renderer costs tens or hundreds of megabytes, so the host never keeps several native tabs open. At any moment there is at most one live native renderer, the foreground tab whose screenshot was just returned. Other tabs are suspended and keep only an identifier, role, browser, title, URL, result count and last-use time in host memory. That is kilobytes per tab instead of browser processes.

States reported in `tab.state` and `tabs[]`:

| State | Meaning | Browser renderer |
| --- | --- | --- |
| `live` | Foreground active tab; the browser is running and showing it | exactly one, only for this tab |
| `hibernated` | Selected foreground tab while the browser is closed after idle, memory budget or closing the previous foreground tab | none |
| `suspended` | Background tab with retained metadata and URL | none |

Tab fields: `id` (`search`, or `page-1`, `page-2`, …), `role` (`search` or `page`), `browser`, `title`, `url`, `resultCount`, `state`, `foreground`, `nativeRenderer`, `lastUsedUtc`. Every image-bearing result carries `tab` (the active tab), `tabs` (all logical tabs) and `foregroundTabId`. `usedLiveBrowser` and `hibernateAfterResponse` are internal protocol fields.

Lifecycle:

1. `browser_search` updates the single `search` tab (URL, title, result count, last use) and makes it foreground. The previously active page becomes `suspended` but is not closed and has no renderer.
2. `browser_fetch({url})` creates a new `page-N` tab and makes it foreground. The previous tab, including search results, stays suspended.
3. `browser_fetch({result:N})` first invokes the numbered link on the live Google page when possible. After navigation it creates `page-N`, leaving `search` in the list. If the live search page is gone, the cached result URL is opened directly; this works after hibernation and after a browser reset.
4. `browser_tabs({action:"list"})` reads only the registry and current memory estimate. It never launches a browser or renderer and never extends the idle timer. `ping` and `browser_search_doctor` behave the same way.
5. `browser_tabs({action:"select",tab:"<id>"})` makes the tab foreground and returns a fresh screenshot. A live tab reloads at its URL in the same instance; a suspended or hibernated tab reopens by saved URL. Dynamic pages may differ from their first capture: this is a reload, not restoration of the old DOM. If the tab belongs to another browser, the previous instance is closed and the needed one starts.
6. `browser_tabs({action:"close",tab:"<id>"})` removes a tab. Closing a suspended tab only edits metadata and does not disturb the live browser. Closing the foreground tab releases the browser (`reason: "tab-closed"`), clears the saved original and promotes the most recently used remaining tab to `hibernated`.
7. `browser_view` with continuation, region, zoom, `full_page: true` or no arguments for a saved page reads the foreground tab's file without changing tabs. `browser_find` and scrolling act on the live foreground tab; if it was hibernated, its URL is restored in a fresh instance while its saved original, cached metadata and continuation cursor remain attached to that tab.

Registry capacity is bounded: 8 logical tabs by default (minimum 2, maximum 64). Creating a tab beyond the limit evicts the least recently used suspended tab; the active tab and `search` are protected while other candidates exist. Latest search result URLs remain cached separately. The registry lives in `BrowserSearchHost.exe` and is lost when the host or DSH restarts, like the result cache.

```js
browser_search({ query: "web browser standards" })
// tab: search (live)
browser_fetch({ result: 1 })
// tab: page-1 (live); tabs: search (suspended), page-1 (live)
browser_view({ region: { x_percent: 0, y_percent: 0, width_percent: 100, height_percent: 50 } })
// reads page-1's saved original; no live browser needed
browser_tabs({ action: "list" })
browser_tabs({ action: "select", tab: "search" })
browser_tabs({ action: "close", tab: "page-1" })
```

Why not native browser tabs? A native renderer per tab multiplies processes and memory, and driving Firefox/Edge tab strips through UI Automation is less reliable than one active tab. Logical tabs provide the agent-relevant capability — returning to an earlier page or search — without multiplying RAM. They are explicitly documented as suspended pages that reload by URL, not instantaneous native tab restoration.

## Efficiency, hibernation and memory

### Why a browser is expensive

One private Firefox instance on Google is not one process. On this machine its tree had 12–15 processes: the parent, several Site Isolation content processes, RDD and GPU/utility processes. Total working set reached roughly 1.5–1.8 GB and private bytes 1.35–1.55 GB. A simple local page used about 10 processes, 1.1 GB working set and 0.9 GB private bytes. Summing working sets counts shared pages several times, so it is an upper estimate; private bytes measures committed private memory. Values depend on the page, browser version, process count and environment. In the final benchmark warm Edge used about 1.0–1.1 GB working set and 0.75–0.9 GB private memory on search, and up to 1.4 GB working set on a tall article; its built-in background extensions and services are part of the tree.

Logical tabs do not multiply that cost: ten suspended pages add no processes. One live tab still costs real memory, so the primary mechanism for 8–16 GB machines is **hibernating the entire instance**.

### Idle hibernation

By default, after **30,000 ms (30 s)** without real browser work the host closes the whole process tree. Only operations that actually used the live browser extend the timer: search, navigation, `find`, scrolling, restoring a hibernated tab. `ping`, `browser_search_doctor`, `browser_tabs({action:"list"})`, closing a background tab and reading a saved original never extend it. Otherwise one diagnostic call could pin 1.5 GB indefinitely.

Hibernation releases 10–15 browser processes and leaves only the host process (typically 30–55 MB working set, about 25–50 MB idle). In the deterministic native test it released 10 processes, about 1.1 GB working set and 0.9 GB private bytes for a local Firefox page. The host records the release in `efficiency.lastHibernate`:

```json
{
  "reason": "idle-timeout",
  "browser": "firefox",
  "releasedProcesses": 10,
  "releasedWorkingSetBytes": 1117000000,
  "releasedPrivateBytes": 916000000,
  "logicalTabsKept": 1,
  "foregroundTabId": "page-1",
  "liveBrowser": false
}
```

Hibernation keeps the last saved original on disk, the continuation cursor, cached `links` and `results`, the active logical tab and all suspended tabs. `browser_view({region})`, `{continuation:true}`, `{full_page:true}` and `{}` for a saved page therefore never start a browser. The test measured 31–39 ms and zero new OS processes. `browser_tabs({action:"list"})` after hibernation takes milliseconds and reports the active tab as `hibernated`, with `liveNativeTabs: 0`.

Operations needing a live DOM — `browser_find`, `browser_view({scroll:…})`, selecting a hibernated tab, a new search or navigation — start the browser again. For `find` and scrolling the host restores the active tab's URL instead of opening Google's start page. The first such call is cold: about 3.3–3.9 s in Firefox including reload, about 2 s in Edge. `find` highlights the match again and scrolling works on the restored live page.

### Memory budget

The second independent guard is `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB`, default **2048 MB**. After a request the host sums private bytes of its own process and the entire browser tree. If the total exceeds the budget, the response is still completed and sent, `resources` gets `hibernateAfterResponse: true`, and immediately after the response is flushed the browser closes with reason `memory-budget`. This guards against pathological spikes and leaks on heavy pages without cutting off capture or reducing image quality. `0` disables the memory limit; the idle timer still applies.

For an 8 GB machine a stricter budget such as `768` or `1024` makes sense: the private browser is then released immediately after each response instead of waiting 30 s. The cost is a cold start on the next request, usually 2–4 s depending on browser and network. On 16 GB keep the default or choose around `1024–1536`. Warm Firefox with typical pages uses about 1.35–1.55 GB private bytes, so a budget below that puts it into "close after every request" mode. This is a deliberate choice between immediate RAM release and warm latency.

### Efficiency settings

Environment variables are read when the native host starts (DSH/plugin start). Invalid values fall back to defaults and out-of-range values are clamped.

| Variable | Default | Range | Effect |
| --- | --- | --- | --- |
| `DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS` | `30000` | `-1…3600000` | Idle delay before hibernation. `0` closes the browser after every response; `-1` disables idle hibernation (the memory budget remains). |
| `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB` | `2048` | `0…262144` | Private-byte threshold for host plus browser tree after a response. `0` disables the check. It is never enforced mid-capture. |
| `DSH_BROWSER_SEARCH_MAX_TABS` | `8` | `2…64` | Maximum logical tabs; LRU suspended tabs are evicted beyond it. |

Example for an 8 GB machine:

```powershell
$env:DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS = '10000'
$env:DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB = '900'
# then launch DSH from this environment
```

### Process and file cleanup

- **Process tree.** The browser is created suspended (`CREATE_SUSPENDED | DETACHED_PROCESS`) on its private desktop and assigned to a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` before resuming. On close the host sends `WM_CLOSE`, waits up to 850 ms for a graceful exit, then calls `TerminateJobObject` and closes the job handle. This terminates content, GPU and utility children as well as the window process and prevents orphans if the host crashes. The test verifies by OS process table that no new Firefox/Edge processes remain after idle hibernation, closing a tab and host exit.
- **One live renderer.** Process count does not grow with logical tabs. Switching tabs reuses the instance; closing the foreground tab or switching browser releases the previous instance before starting another.
- **Temporary files.** The current original lives until the next capture, new search/navigation, foreground tab close or exit. Derived PNGs (tiles, continuations, regions, viewports) and stale native downloads are deleted at the start of the following request, after the previous response has been delivered to Node. Plugin disposal removes the entire temp folder. This keeps disk use bounded; it does not affect RAM directly.
- **No quality trade-offs disguised as savings.** Disabling Edge component extensions with `--disable-component-extensions-with-background-pages` reduced processes, but repeated checks showed Google presenting a captcha to Edge much more often. The flag is not shipped: stable results matter more than saving a few processes. For the same reason the plugin does not disable Firefox Fission/Site Isolation, spoof User-Agent or bypass captchas. Savings come from managing our own isolated instance and keeping one live tab, not from degrading page compatibility or completeness.

### Memory accounting in responses

`resources` appears in tool results and in `browser_search_doctor`:

| Field | Meaning |
| --- | --- |
| `liveBrowser`, `liveNativeTabs` | whether the private browser is running and how many native tabs are live (0 or 1) |
| `browserProcesses` | number of processes in the browser tree, including parent and children |
| `browserWorkingSetBytes`, `browserPrivateBytes` | summed working sets and private bytes of browser processes |
| `hostWorkingSetBytes`, `hostPrivateBytes` | memory of `BrowserSearchHost.exe` itself |
| `totalWorkingSetBytes`, `totalPrivateBytes` | host plus browser totals |
| `idleTimeoutMs`, `memoryBudgetBytes`, `maxTabs` | active efficiency policy |
| `lastHibernate` | reason, time, browser, released process count and bytes of the latest release |
| `efficiency.hibernatedSinceLastRequest` | true after a release (idle, memory budget or foreground tab close) and cleared by the next successful live browser request; read-only views, `ping`, doctor and tab listing never clear it |
| `hibernateAfterResponse` | present only when the browser will close after this response because of the memory budget |

These are host-side estimates, not Task Manager readings. Working set includes shared pages and overstates the physical-memory delta; private bytes measures committed private memory. The budget check uses the private-byte sum.

### Whole-page attachment limits and readable fallbacks

The native original can be larger than one attachment accepts. The limits are 16,000,000 source pixels, 8192 px per side and 32 MiB (`32 * 1024 * 1024` bytes). `DSH_BROWSER_SEARCH_WHOLE_IMAGE_MAX_PIXELS` can lower or raise the pixel trigger within 100,000-1,000,000,000; the live regression test lowers it to 2,000,000 to exercise the path with a local 1445x16017 page. The host never transcodes or downsamples the original to make it fit. It returns the first readable 1:1 tile (for that fixture, 1445x2048 px, about 25 KB PNG) with `selection: "bounded-fallback"` and top-level `captureFallback.kind: "bounded-preview"`. The saved original keeps its exact bytes and dimensions; a later `region` reads 1445-pixel-wide source rows, `browser_view({full_page: true})` returns another first-tile fallback and advances the cursor to y=2048, so `continuation` then returns the next 2048 px tile.

Native full-page capture itself can fail on a huge or slow page before any original exists. Firefox's preview timeout is `DSH_BROWSER_SEARCH_FIREFOX_PREVIEW_TIMEOUT_MS`, default 45,000 ms (allowed 1-60,000). If the first attempt fails and enough of the original 90-second budget remains, the host retries once in a fresh browser. If that also fails, `DescribeFallbackAfterCaptureFailure()` accounts for the elapsed time in `durationMs`, restarts a bounded recovery budget and reopens the same URL in a fresh browser. `Describe(..., captureFailure)` then takes a normal live viewport screenshot through `PrintWindow` instead of entering the native full-page branch. The tool returns `ok: true` with a readable image such as 1461x911 px, ordinary navigation metadata and top-level `captureFallback: { used: true, kind: "live-viewport", reason: "native-capture-failed", message, requestedFullPage, nativeError }`. It does not return a failed-tool notification. The deterministic regression forces this with a 1 ms preview timeout and asserts the viewport dimensions, fallback fields, live session and elapsed duration. Normal pages are unaffected and continue to return whole originals up to the limits.

## Slow pages, retries and saved results

Navigation waits and native rendering have separate limits inside the request budget. Firefox's Reload-button check runs for at most 15 seconds per navigation; a page can therefore take several seconds to respond and still be captured normally. Firefox's 15-second preview limit applies to one capture attempt, not to the whole request.

If a native capture fails after the browser was navigating (for example, a preview did not appear even after the readiness wait), `Fetch` and `FetchUrl` retry once in a fresh private browser instance, provided the first attempt used less than half of the 90-second budget. `Search` also retries once in a fresh instance under the same condition. A `browser_fetch({result:N})` attempt remembers the destination address before requesting its screenshot and uses that direct address for its retry, so it does not depend on the old page or its search results still being open.

The host keeps the URLs of the latest `browser_search` results separately from the live browser. When `browser_fetch({result:N})` is called, it first invokes the numbered link on the open results page. If that browser page is gone (for example because the host reset the browser after a failed capture) or the link cannot be invoked, the host opens the saved URL instead of failing with "Search result #N is not available". After a result has been opened, its resolved destination address is remembered so reopening it uses that address directly. A new `browser_search` replaces the saved list; if the host process itself exits, the list is lost and the error asks for a new search.

## Tool results and attachments

`present()` in `index.js` reads the file whose path the host returned and passes its bytes to `ctx.attachments.saveImage`. Attachment names are `browser-search-snapshot.png` or `browser-fetch-snapshot.png` for an automatic tile, `browser-view-continuation.png` for a continuation, `*-fullpage.png` or `*-fullpage.jpg` for a whole original, and `browser-view.png` for a region. `mediaType` is taken from the actual file format, not from the extension. Results also carry `tab`, `tabs`, `foregroundTabId`, `resources` and, when selecting a tab, `tabAction: "selected"`. `browser_tabs({action:"list"})` and `close` have no attachment: `present()` returns `kind: "tabs"`, the tab list, `closedTab` when applicable, `liveNativeTabs`, `suspendedLogicalTabs`, `resources` and `durationMs`.

`resultSummary` builds the text part. For a tile, the first line starts with `Browser snapshot (not the full page)`; for a continuation it starts with `Browser snapshot continuation (not the full page)`. The following text gives the format and size of the returned PNG, the pixel range, the full page size, the source command and the next step. An explicit whole original states that it was requested with `full_page: true`; an automatic one states that the page fits the 2048 px limit. The `Active tab: …` line names the tab id, role and state, the number of logical tabs and the number of live native tabs. `tabsSummary()` for `browser_tabs` lists ids, titles, URLs, states, roles and result counts, plus current private browser memory or that the browser is hibernated at 0 MB. `browser_search_doctor` and `ping` report `defaultCapture: "auto"`, `snapshotLimitPx: 2048`, supported full-page commands, `efficiency` (policy and last release) and `resources`. `client.js` parses image text and shows browser, dimensions, format and a badge such as `Not the full page` or `Next unseen tile`; `browser_tabs` gets its own "Browser tabs" / "Вкладки браузера" row. Clicking an image opens the attachment the model received in a lightbox.

### Page metadata, organic results and navigation

`FindCurrentDocument()` is the single starting point for `links`, `results`, result clicking, `browser_find`, scroll and the wait for search results. It considers only enabled, non-offscreen `Document` controls whose `ValuePattern` URL is http(s) or a browser error document. Firefox keeps documents from earlier navigations in the tree and marks those stale nodes `IsOffscreen = true`; for example, after search -> open MDN -> direct Example Domain, the raw window tree still contained offscreen Google and New Tab documents beside the active Example Domain document. Reading the window root therefore mixed 48 old Google links and four hidden new-tab shortcuts into Example Domain. Edge can expose its downloads pane as another non-offscreen `Document`; its `edge://downloads-hub/` URL is not the active http(s) page. The current document is scored by window-title match, URL match with the address bar and valid on-screen area. `links` and `results` are read only with `doc.FindAll(TreeScope.Subtree, ControlType.Hyperlink)` from that document.

`TryReadPageSnapshot()` records the document runtime id, name, URL, window title and address before reading, then locates the current document again and compares all of them afterward. If any changed, the snapshot is discarded and retried until the 3-second metadata window expires. `Describe()` stores `storedLinks`, `storedResults`, the session title and `currentTab.resultCount` only from a validated snapshot. If no stable document can be read, it returns empty lists, sets `navigation: { ok: false, kind: "unstable-document", error: "DOCUMENT_CHANGED_DURING_READ", ... }`, and does not cache old metadata. `AttachLivePageData()` used by find, scroll and the older full-page operation uses the same current-document reader but never overwrites cached data of another page. This is why a warm Firefox page tab reports `resultCount: 0` and only its own links, while the suspended `search` tab keeps its original organic result count.

Google result numbering is structural. In both Firefox and Edge, every organic block is an ancestor `Group` whose UI Automation `ClassName` contains the result-container classes (`wHYlTd` plus `tF2Cxc`, `Ww4FFb` or `asEBEc`). Its heading anchor has class token `zReHs`; Firefox adds one plain heading `Group` between the link and result container, Edge exposes the link as a direct child of the container. `BuildOrganicResults()` walks up at most five control-view parents from each `zReHs` link, requires one organic container per runtime id, keeps document order and excludes empty names, non-http(s) values and exact auxiliary labels. AI-overview citations use other anchor classes such as `PMDqCb`, `gQWhZ` and `vIWmYe`; `Read more` uses `vzmbzf`, translate uses `dEEN8c`, sitelinks use `X7DFsf brKmxb` inside `ListItem` under the result block, and related searches or questions are outside the organic blocks. Looking only for `google.com/goto` or `/url` was wrong because all of those controls share the redirect shape. The live regression observed 9-10 organic rows in each browser for `web browser standards`, with any ranking changes reflected as different valid organic sites rather than as stable fixed positions. `browser_fetch({result:N})` invokes the same ordered organic link elements, so a number cannot address a citation or sitelink. If the numbered link cannot be invoked after a reset, the cached redirect URL from that same organic row is opened directly. `index.js` forwards `browser` for both the `url` and `result` branches; a requested browser different from the currently warm one releases that process and starts the requested browser for the cached result.

`Describe()` attaches `navigation` for search and fetch. On a loaded page it is `{ ok: true, kind: "page", title, finalUrl, httpStatus: null }`. UI Automation exposes the rendered document and its `ValuePattern` URL, not the HTTP response status, so `httpStatus` is explicitly `null` rather than invented. A Firefox network error page keeps the attempted https URL in its document value but has a localized error title (`Problem loading page`, `Проблема при загрузке страницы`, and the other known Firefox network-error titles); its text nodes contain a code such as `PR_END_OF_FILE_ERROR`. An Edge error document has `chrome-error://chromewebdata/` as its value and text such as `ERR_CONNECTION_CLOSED`. `ReadNavigationErrorCode()` recognizes those native error pages and extracts the browser code. The result is `{ ok: false, kind: "network-error", error: code, finalUrl, httpStatus: null }`. `present()` sets the tool value `ok: false` while still attaching the diagnostic browser screenshot; `resultSummary` starts an explicit `Navigation failed (code)` warning telling the model not to cite the error page or its links. No Google residue or chrome links are attached to such a page. This is a structured tool outcome, not an ordinary successful page load.

## Isolation and limits

The native host starts the browser on a separate non-displayed desktop inside `WinSta0`. It does not use the user's profile, desktop focus or clipboard, `SendInput`, CDP or DevTools, extensions, injected scripts, virtual machines or display drivers. Input and navigation go through UI Automation: `ValuePattern.SetValue`, `InvokePattern.Invoke`, `SelectionItemPattern.Select`, `ExpandCollapsePattern.Expand`, `ScrollPattern` and `ScrollItemPattern`. Enter is posted as a window message. UI Automation is in principle visible to the browser and the operating system.

If the `BrowserSearchHost.exe` process exits or is restarted while the plugin is still loaded, `NativeHost` in `index.js` discards the dead child process. Pending requests fail, and the next call starts a new host. Cancellation through `AbortSignal` rejects the wait immediately and leaves no tool call hanging.

Only installed Firefox and Microsoft Edge are supported. The plugin evaluates and crops the file the browser actually saved, so it cannot promise a full capture of a horizontally overflowing page when Edge saved only the window width. Very long pages can also hit the limit of the browser's built-in command.

## Tests

`tests/client-model.mjs` is a fast test with no browser or GUI. It loads the real client factory with a stubbed module loader and checks tool registration, locale key parity, placeholder interpolation, parsing of current and legacy result text, row summaries, captions and preview geometry. The client view keeps support for result wording recorded by earlier releases.

`tests/consent-and-tools.mjs` is an integration test. It starts a local HTTP server with a wide page, uses a temporary `DSH_HOME`, a mock consent answerer and a mock attachment receiver, and never writes the real user's consent. It calls the registered tools and checks:

- registration of the six tools, version `0.3.0-alpha.7`, automatic mode, absence of unsupported browsers from schemas/descriptions/guide, and `browser_tabs` actions `list`, `select`, `close`;
- that the doctor reports state without launching a browser or asking for consent;
- that after a search `browser_tabs({action:"list"})` shows one live `search` tab with results, process count and memory without starting another browser; after opening a result it shows live `page-1` and suspended `search`; the model text and client label are correct;
- Firefox on tall live search results: the default result is only a tile of the first 2048 px of a taller original, marked not the full page; continuation covers the rest of the page without gaps or overlap; tiles differ; continuation after the last tile fails;
- Firefox: opening result #1 from the live Google page navigates to the destination and captures it;
- Firefox: a `region` read with enlargement, `browser_find` with an amber outline and an unchanged saved original;
- Firefox: a short `example.com` page returned whole by default, then no unseen continuation;
- Firefox: a local page delayed by 2.5 seconds still returns a whole native capture instead of exhausting the request budget while the preview renders;
- Firefox: explicit `full_page: true` on Wikipedia, after which `browser_view({})` returns only the bounded top tile;
- Firefox: a wide local page whose original exceeds 2048 px, with the right-hand tile starting at x=2048 and no repeated columns;
- Edge: a tall Wikipedia page whose PNG tile is cut from the native JPEG, continuation and `region` reading the same file, and explicit `full_page: true` returning the original JPEG without re-encoding;
- Edge: a second capture in the same browser instance after the Web capture editor closes;
- invalid combinations of `continuation` with `region`, and continuation after the whole original was returned;
- consent asked once, persisted, revoked by deleting the file, and refusal that writes nothing.

The integration test needs Windows, installed Firefox and Edge, and network access. Google and Wikipedia can change markup or page dimensions, so the live assertions may need updating. For the `browser_find` check the test takes a word from the title of the first live result instead of relying on a fixed word in Google output.

`tests/result-recovery.mjs` drives the native host directly without the DSH client. It needs Windows, installed Firefox and network access for one live Google search. It checks the same delayed-response capture and then verifies that `result:1` can be reopened after the host closes its browser, and that an unvisited saved result such as `result:2` still opens from the cached search URLs.

`tests/live-regressions.mjs` calls the registered tools with a temporary `DSH_HOME`, mock consent and mock attachment store. It uses live Google in Firefox and Edge for `web browser standards`, verifies every returned row has a destination URL, excludes the auxiliary labels and requires 5-12 unique contiguous rows, then opens a known organic result and checks that the navigation host matches the site printed in the numbered row. After opening a Firefox result it navigates directly to `https://example.org/`: results must be empty, links must be exactly the single `Learn more` link of Example Domain, the page tab must report zero results and the suspended search tab must keep its own count. An Edge search, a direct Firefox fetch and then `browser_fetch({result:2, browser:"edge"})` verify that the browser argument is honoured when another browser is active and that the opened host matches the title's printed site; a doctor call verifies the hibernation flag cleared. Both browsers fetch an `.invalid` URL and must return `ok: false`, `navigation.kind: "network-error"` with the browser's code, an attached diagnostic screenshot and a warning in the text. Finally, a local 12000 CSS px tall page is fetched in Firefox with `full_page: true` while `DSH_BROWSER_SEARCH_WHOLE_IMAGE_MAX_PIXELS` is lowered to 2,000,000. The result must stay `ok: true` and contain a readable 1445x2048 PNG tile at 1:1 with `selection: "bounded-fallback"`, `snapshot: true`, `autoSnapshot: false`, `fullPage: false`, `nextSlice.y: 2048`, top-level `captureFallback.kind: "bounded-preview"`, original dimensions/bytes and a text warning. The attached PNG must be the raw ~25 KB tile, never a downscaled page. A later `region` returns full 1445-px source rows from the unchanged 1445x16017 original, `browser_view({full_page: true})` returns the same readable first tile with its own `captureFallback`, and `continuation` returns the next tile at y=2048. The test needs Windows, both browsers and network access; live ranking may change between runs, so its assertions intentionally accept any visible organic rows that follow the structural checks rather than one frozen order.

`tests/tabs-and-efficiency.mjs` is a deterministic native-host test that needs no internet: a local HTTP server provides four pages, including a tall one. It runs the host with short timeouts supplied through the documented environment variables and checks:

- an empty tab registry and `ping` without launching a browser;
- the first tall page: a bounded 1445×2048 snapshot from a 1445×3769 original, one live `page-1`, a real process-tree count and nonzero private memory;
- `browser_tabs list` and a `region` read create no processes, do not restart the browser and do not extend the idle timer;
- idle hibernation: reported browser processes drop to zero, reason `idle-timeout`, released process count and bytes; an independent Windows process-table check confirms no new Firefox/Edge processes remain, while new children of an already-running user Firefox process are ignored;
- `region` and `continuation` after hibernation never wake the browser: about 31–39 ms, the correct second tile of the tall original, `session.hibernated: true`, `pid: -1`, `liveNativeTabs: 0`; the previous response's derived files are removed while the original remains;
- a second host with short idle time: `browser_find` wakes a hibernated tall tab and highlights its text, clears `efficiency.hibernatedSinceLastRequest`, leaves cached results, the 1445x3769 original and `nextSlice.y: 2048` untouched; after another idle period, scrolling wakes the same tab and again leaves the original and cursor untouched; continuation still returns the y=2048 tile and `browser_view({full_page: true})` returns the original 1445x3769 PNG. This is the regression that failed when `EnsureBrowser` called `CloseBrowser` and erased stored state during wake;
- a new page after hibernation: `page-1` becomes `suspended`, `page-2` is `live`, `liveNativeTabs` is 1 and the process tree stays within two helper processes of the first cold session because of the suspended tab;
- selecting `page-1`: it becomes `live`, `page-2` becomes `suspended`, title and dimensions match the reloaded page;
- `maxTabs=3`: after four pages the least recently used suspended `page-2` is evicted while the active tab and the others remain;
- closing a suspended tab leaves the live browser untouched; closing the foreground tab releases the process tree with reason `tab-closed` and promotes the next tab to `hibernated`; that tab can be selected and reopened;
- a separate run with `DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB=1` and idle hibernation disabled: the response sets `hibernateAfterResponse: true`, the browser closes with reason `memory-budget`, and a following `continuation` still reads from disk without launching a browser;
- a separate run with `DSH_BROWSER_SEARCH_FIREFOX_PREVIEW_TIMEOUT_MS=1`: every native full-page preview attempt times out, yet fetching the local Beta page still returns `ok: true` after retry and recovery with a readable 1461x911 PNG viewport screenshot (`captureScope: "current-browser-window"`, no `fullPage` or `snapshot`), ordinary loaded navigation metadata, top-level `captureFallback: { used: true, kind: "live-viewport", reason: "native-capture-failed", nativeError }`, and `durationMs` counting the failed attempts. The browser remains live for the following `ping`, which reports the hibernation flag cleared;
- after host exit no browser processes remain.

This test does not use Google and is independent of captchas and network. It needs Windows, installed Firefox and PowerShell for the OS process-table check, and takes roughly a minute because of several idle waits and cold starts.
