# Browser Search for DeepSeek Harness

Browser Search is a Windows plugin for DeepSeek Harness. It lets an agent search Google, open a page and look at what a real browser rendered. The browser is an installed Firefox or Microsoft Edge, started on a separate hidden Windows desktop with a temporary profile.

Current source version is `0.3.0-alpha.6`. Requires DSH `0.3.0-rc.4` or newer. Windows only.

## Screenshots

`browser_search` and `browser_fetch` use the browser's own full-page capture. What comes back depends on the size of the saved image:

- Up to 2048 px wide and 2048 px high: the whole file, PNG from Firefox or JPEG from Edge.
- Larger on either side: one PNG tile cut from the top-left corner at 1:1 pixels, at most 2048x2048 px. The result starts with `Browser snapshot (not the full page)` and includes the full page size, the pixel box shown and the command for the next part.
- With `full_page: true`: the complete saved page in one attachment, even if it is larger than 2048 px.

The original file stays on disk for the current browser session. A snapshot, a continuation tile and a region are all read from that one file.

### Continuation

```js
browser_view({ continuation: true })
```

Returns the next unseen tile of the same saved page, up to 2048x2048 px, in row order. Earlier tiles are not repeated and there is no new capture. When the last tile has been returned, the text says that the whole saved page has now been delivered.

### Whole page

```js
browser_search({ query: "...", full_page: true })
browser_fetch({ url: "https://...", full_page: true })
browser_view({ full_page: true })
```

`full_page: true` in search or fetch asks for the whole native capture upfront. After a bounded snapshot, `browser_view({ full_page: true })` returns the whole saved original, including parts already shown. Tall images can be very large and may be scaled down for display, so this is most useful when you already know the page size. `full_page: false` requests a live viewport capture with the browser window frame.

`browser_view({})` without arguments returns a saved page whole only if it fits within 2048 px. For a larger page it returns just the top tile. A `region` with `x_percent`, `y_percent`, `width_percent` and `height_percent` reads any rectangle of the saved image, and `zoom` from 1 to 4 enlarges its existing pixels. Passing `scroll` and optional `pages` moves the live viewport instead.

## Tools

| Tool | What it does |
| --- | --- |
| `browser_search` | Searches Google in installed Firefox or Edge. Returns a screenshot and numbered results from the browser accessibility tree, including results below the visible area. |
| `browser_fetch` | Opens an absolute http(s) URL or a numbered result from the latest search. |
| `browser_view` | Continues a snapshot, returns the whole saved original, crops a region with optional zoom, or scrolls the live viewport. |
| `browser_find` | Finds text on the live page, scrolls to the match and outlines it in amber on a viewport screenshot. The saved full-page original is left untouched. |
| `browser_search_doctor` | Reports the host version, installed browsers, capture policy and consent state. Does not launch a browser, ask for consent or send input. |

## How capture works

The full-page image is produced and saved by the browser:

- Firefox uses its built-in Screenshot command: Save full page, then Download. The result is PNG.
- Microsoft Edge uses Settings and more, Screenshot, Capture full page, then Save. The result is JPEG.

The native host clicks those controls through Windows UI Automation, waits for the saved file to settle and checks its format and dimensions. It moves the file into its temporary folder without re-encoding it. Crops, zoomed regions and continuation tiles are drawn from that saved original.

There is no stitched viewport capture. The plugin does not use CDP or DevTools, extensions, injected page scripts, a headless browser, virtual machines, virtual display drivers or the clipboard.

Browsers impose their own limits on very large pages. In a local 3000 CSS px wide fixture at 130% scale, Firefox saved the full width as a 3913x1173 PNG, while Edge saved a JPEG only 1277 px wide, the width of the viewport. The plugin works with whatever the browser saved.

## Install

You need Windows, DSH `0.3.0-rc.4` or newer, and Firefox and/or Microsoft Edge installed. The package contains the prebuilt `native/BrowserSearchHost.exe`; users do not need to compile anything.

Published archives are on the [Releases](https://github.com/2kiss/dsh-browser-search/releases) page. The latest published prerelease is `v0.3.0-alpha.4`, which predates the bounded snapshot behaviour described above. Current `main` is `0.3.0-alpha.6`. To package it yourself, run `npm pack` in `plugins/browser-search` and use the resulting `.tgz`.

1. Open Plugins, then Installed, then Add plugin in DSH.
2. Enter the absolute path to the `.tgz` (or a release asset URL) and confirm Install.
3. Keep Browser Search enabled and start a normal root-session chat. For example, ask: "Открой https://example.com и покажи страницу."
4. The first browser call opens a consent card. Allow access there. The first launch can take a while while the private browser starts.

## Consent and isolation

The first browser call asks for consent through a DSH question card. A subagent cannot grant it; the call has to run in the root session. The answer is stored in `%DSH_HOME%\browser-search\consent.json`, and deleting that file revokes it. A refusal writes nothing.

The browser uses its own temporary profile, separate from the user's sign-ins, history and extensions. It runs on a non-displayed desktop inside `WinSta0`; the user's desktop focus and clipboard are not used. Closing the plugin or DSH closes the browser and removes the temporary profile and screenshots. The model sees only the screenshots returned by the tools.

## Build and test

```powershell
# Disable the plugin first: Windows locks a loaded EXE and csc cannot overwrite it.
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1

node tests/consent-and-tools.mjs
```

The native host is a single C# file compiled with the .NET Framework 4.x compiler that ships with Windows. The DSH side is plain ESM with no runtime dependencies.

The integration test starts real Firefox and Edge, so it needs Windows, both browsers installed and network access. It uses a temporary `DSH_HOME`, a mock consent card and a mock attachment store, and does not touch the real consent file. It covers granting, denying and revoking consent, the automatic size limit, continuation tiles, region and zoom reads, text search on a live page and explicit full-page captures. The test pages are live, so results can change with Google or Wikipedia markup or when the network is unavailable.

Technical notes are in [plugins/browser-search/docs/DETAIL.md](plugins/browser-search/docs/DETAIL.md) (Russian). The plugin page copy is in [plugins/browser-search/README.md](plugins/browser-search/README.md) (Russian).

License: MIT.
