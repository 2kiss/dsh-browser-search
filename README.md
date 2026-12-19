# Browser Search for DeepSeek Harness

**Real installed Firefox or Microsoft Edge. Real browser screenshots. Nothing stitched.**

Windows plugin for DeepSeek Harness (`0.3.0-alpha.5`). It lets a DSH agent search Google in a real browser, open pages and inspect what they actually look like. The browser is driven on a separate, non-displayed Windows desktop with its own temporary profile.

<img src="docs/media/hero.png" alt="Browser Search: a real browser native screenshot, bounded to 2048 pixels by default with continuation for large pages" width="100%">

## What changed in alpha.5

Full-page screenshots are no longer returned by default for every site. The plugin uses a simple pixel budget.

| Native screenshot saved by the browser | What the model receives by default |
| --- | --- |
| Fits within **2048 px in both width and height** | The whole browser-native screenshot: PNG from Firefox or JPEG from Microsoft Edge. |
| Wider or taller than 2048 px | **A bounded snapshot, not the full page.** Only one tile of at most 2048×2048 px, cropped at 1:1 pixels from the top-left of the saved native image, as PNG. |
| Either side is larger and the model explicitly passes `full_page:true` | The whole native screenshot in one image, as an opt-in. It can be very tall and may be normalized for display. |

When a snapshot is returned, its text starts with **`Browser snapshot (not the full page)`** and includes the saved page dimensions, the pixels shown and the next command. The saved native original stays available for the rest of the browser session.

### Continue without re-reading what was already shown

```js
browser_view({continuation: true})
```

Each call returns the next unseen tile of at most 2048×2048 pixels from the same saved original, in row order. Earlier tiles are not repeated. There is no new browser capture and no stitching: the host reads a rectangle from the file the browser already saved. A page 1445×7836 returns a 1445×2048 snapshot first, then tiles 1445×2048, 2045×2048 and finally the remaining 1445×1692. For a page wider than 2048 px the next tile is the unseen right-hand part. When the last tile is returned, the model is told that the whole page has been delivered across tiles.

### Whole page is opt-in

```js
browser_search({ query: "…", full_page: true })
browser_fetch({ url: "https://…", full_page: true })
browser_view({ full_page: true }) // whole saved original after a snapshot
```

`full_page:true` requests the entire native screenshot from the start, or returns the whole saved original later. It includes parts already seen. It is **not recommended for unfamiliar sites where the content size is unknown**: a whole tall image is expensive and may be downscaled for display. It is useful when the model already expects the page size, for example after reading several pages on one site and deciding it needs the complete page. `full_page:false` remains the explicit live-viewport capture with the browser frame.

The model is given this policy in its system prompt. The rule is also built into the tool results, so a page that happens to be short is returned whole without an extra call.

## How the image is made

| Browser | Native command used | File the browser saves | Default for a large page |
| --- | --- | --- | --- |
| Firefox | Built-in **Screenshot → Save full page → Download** | PNG | PNG snapshot cropped from the saved original |
| Microsoft Edge | Built-in **Settings and more → Screenshot → Capture full page → Save** | JPEG | PNG snapshot cropped from the saved original |

The plugin opens the browsers' own controls through Windows UI Automation, waits for their native preview and moves the file the browser saved into its temporary folder. It does not take a viewport screenshot and stitch tiles. `browser_view` only crops or enlarges pixels of the saved original; the snapshot is a plain rectangular crop. Edge's native output is JPEG because Edge chooses that format. No DevTools/CDP, extension, injected page script, headless browser, virtual machine, virtual display driver or shared clipboard is used.

Wide pages deserve one precise note: in the alpha.5 fixture, Firefox saved a native PNG wider than 2048 px and the width cap plus right-hand continuation were verified on it. Edge's built-in Web capture saved only a viewport-width JPEG for that horizontally overflowing fixture. Very wide or very tall pages remain subject to each browser's own native capture limits.

## Tools

| Tool | Purpose |
| --- | --- |
| `browser_search` | Google search in installed Firefox or Edge. Returns automatic capture plus numbered results from the browser accessibility tree, including off-screen results. |
| `browser_fetch` | Opens a result number from the latest search or an absolute URL. Returns automatic capture. |
| `browser_view` | `{continuation:true}` returns the next unseen tile. `{full_page:true}` returns the whole saved original. `region` with `x_percent`, `y_percent`, `width_percent`, `height_percent` reads an arbitrary saved rectangle; `zoom` 1–4 enlarges only existing pixels. `scroll` and `pages` move the live viewport. |
| `browser_find` | Finds accessible text on the live page, scrolls it into view and outlines the match in amber on a viewport screenshot. The saved original is untouched. |
| `browser_search_doctor` | Reports host version, installed browsers, the auto-capture policy and consent state. Does not launch a browser, ask for consent or send input. |

Only Windows is supported. The alpha has been exercised with installed Firefox and Microsoft Edge on the development machine. Two installed browsers are detected; with no explicit choice the plugin keeps the current browser, or starts Firefox first and Edge otherwise.

## Install

**For a non-technical walkthrough, open the [visual install guide in Russian](marketing/install/install-guide.pdf).** It uses the DSH interface, with no terminal commands. Editable web version: [marketing/install/index.html](marketing/install/index.html).

Short version for DSH Desktop on Windows:

1. Download [`local-dsh-browser-search-0.3.0-alpha.5.tgz`](https://github.com/2kiss/dsh-browser-search/releases/download/v0.3.0-alpha.5/local-dsh-browser-search-0.3.0-alpha.5.tgz).
2. Open **Plugins → Installed → Add plugin** in DSH.
3. Enter the release tarball URL above or the absolute path to the downloaded `.tgz`; confirm **Install**.
4. Leave **Browser Search** enabled. Start a normal root-session chat and ask a plain question, for example: “Открой https://example.com и покажи страницу.”
5. On the first browser call, choose **Разрешить** in the consent card. The first native capture may take tens of seconds while the private browser starts.

The package declares `engines.dsh >= 0.3.0-rc.4`. Installation needs DSH's normal package management; the release contains the prebuilt native host, so there is no build step for users. Use the latest alpha release page for the matching file and checksum. Earlier [v0.3.0-alpha.4](https://github.com/2kiss/dsh-browser-search/releases/tag/v0.3.0-alpha.4) remains available as the previous full-by-default prerelease.

## Verified in alpha.5

`node tests/consent-and-tools.mjs` runs through the registered plugin tools with a mock DSH answerer, a mock attachment receiver and its own temporary `DSH_HOME`. It never writes the real user's consent. The final alpha.5 run passed all checks in 203 seconds on Windows with live network pages:

- Firefox, Google search `aaii index it's`: native raster 1445×2934. Default result was only the 1445×2048 snapshot, explicitly marked not full. One continuation returned the final unseen tile 1445×886 at y=2048..2933. The two PNG tiles were different and covered the page without overlap or gaps.
- Firefox, the same tall result: `browser_view` region at 1.2× returned a 1387×704 PNG crop from the saved original. `browser_find("Bullish")` highlighted the live match and left the saved 2934 px original intact.
- Firefox, short `https://example.com/`: native PNG 1445×976 fits both sides of the budget, so it was returned whole by default. `browser_view({continuation:true})` correctly reported there was no unseen tile.
- Firefox, explicit `full_page:true` upfront on Wikipedia *Web browser*: complete native PNG 1445×7836, 1,725,106 bytes. Calling `browser_view({})` afterwards still returned only a 1445×2048 bounded snapshot, never the oversized page whole.
- Firefox, local wide fixture, 3000 CSS px at 130%: native PNG 3913×1173. Default snapshot was 2048×1173, pixels x=0..2047. One continuation returned the unseen right side 1865×1173, pixels x=2048..3912. The original saved width stayed 3913.
- Edge, Wikipedia *Web browser*: Edge saved its native JPEG 1277×7153. Default result was a 1277×2048 PNG snapshot cropped from that JPEG. Continuation returned the next unseen 1277×2048 PNG tile at y=2048..4095. An arbitrary 12% band at 1:1 returned 1277×858 PNG from the saved JPEG.
- Edge, explicit whole saved original: raw native JPEG 1277×7153, 2,224,758 bytes, returned unchanged in one attachment. A second native capture in the same Edge instance via `browser_search({query:"OpenAI", full_page:true})` returned raw JPEG 1277×3682 and 20 accessible results, confirming the editor was cleaned up.
- Consent was requested once, persisted, not requested for stored reads or a second capture, asked again after deleting the consent file, and a denial persisted nothing.

Tall originals are normalized or downscaled by DSH when displayed as one attachment; the original saved file remains available to `browser_view` for source-pixel crops. Link text and numbers in a screenshot are usable only if they are actually legible. No captcha or anti-bot guarantee is made.

## Consent and isolation

The first browser call asks the user through DSH's question card. Subagents cannot grant consent. Approval is stored in `%DSH_HOME%\browser-search\consent.json`; deleting that file revokes it. A refusal saves nothing. The plugin's private browser profile is separate and contains none of the user's sign-ins, history or extensions. The browser runs on a separate non-displayed desktop in `WinSta0`; the user's desktop focus and clipboard are not used. When the plugin is disposed or DSH closes the host, the browser is closed and temporary profile and screenshot files are removed. The model sees the screenshots of the pages visited.

## Build, test and contribute

```powershell
# Build while the plugin is disabled: Windows locks the loaded EXE.
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1

# Real browsers, local wide fixture, temporary DSH_HOME, mock consent UI.
node tests/consent-and-tools.mjs
```

The host is one C# file compiled with the .NET Framework compiler included with Windows. The DSH side is plain ESM with no runtime dependencies. Technical notes: [plugins/browser-search/docs/DETAIL.md](plugins/browser-search/docs/DETAIL.md) (Russian). Package README for the DSH plugin page: [plugins/browser-search/README.md](plugins/browser-search/README.md).

## Promotion kit

- [Marketing playbook](marketing/PLAYBOOK.md) — positioning, audiences, channels, launch waves, metrics and honest claims.
- [Ready-to-publish copy](marketing/COPY.md) — release announcement, long README-style post, short social posts, demo script and answers to likely questions in Russian and English.
- [Visual install guide](marketing/install/index.html) — print-ready Russian guide for people who simply want to use the plugin; [PDF](marketing/install/install-guide.pdf) and [share card](marketing/assets/social-card.png) included.

License MIT. Current release: [v0.3.0-alpha.5](https://github.com/2kiss/dsh-browser-search/releases/tag/v0.3.0-alpha.5).
