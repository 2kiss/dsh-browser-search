# Browser Search for DSH

**Your AI finally sees the web. Real browser. Real screenshots. No stolen focus.**

[![Windows](https://img.shields.io/badge/platform-Windows%2011-2563eb?logo=windows&logoColor=white)](#platform-and-status)
![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.4-0ea5e9)
[![Status](https://img.shields.io/badge/status-alpha%200.3.0--alpha.1-f59e0b)](#platform-and-status)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)

Browser Search is a DeepSeek Harness plugin that gives the model a **real installed Firefox, Edge or Chrome** and returns **readable screenshots** instead of a text-only page dump. The browser runs on a private, non-displayed Windows desktop: no visible window, no focus stealing, no shared clipboard writes, no browser extension, no CDP and no injected page scripts.

### What the model actually receives

These are real PNGs returned by Browser Search during testing — not mockups.

| Google results at 130% browser scale | In-page find: jumped deep below the fold |
| :---: | :---: |
| ![Edge Google results at 130 percent](docs/media/edge-search-130.png) | ![Firefox find outlining a match deep in Google results](docs/media/firefox-find-aaii.png) |
| `browser_search` · Edge 159 · 1441×900 | `browser_find("AAII", occurrence: 8)` · Firefox 162 · 1461×911 |

> **Plugin-side preview.** Inside DSH every Browser Search call has its own compact **“Model view”** card, similar to Computer Use: it shows the actual screenshot attachment delivered to the model, browser/scale/result metadata, a waiting state while consent is pending, and click-to-enlarge full-size lightbox. See [the preview section](plugins/browser-search/README.md#как-выглядит-превью-в-dsh).

## Highlights

- **Real browser, not an HTTP text scraper.** Google opens in Firefox/Edge/Chrome and the model inspects the rendered results page. Screenshots are captured from the real window at ~1440×900 with `PrintWindow(PW_RENDERFULLCONTENT)`.
- **130% browser scale by default.** Firefox uses `layout.css.devPixelsPerPx=1.30`, Edge/Chrome use `--force-device-scale-factor=1.30` with a correspondingly smaller logical window. Text and controls are larger for vision models while screenshots stay a reasonable size.
- **Five focused tools.**
  - `browser_search` — Google query → screenshot + numbered results, including off-screen results.
  - `browser_fetch` — direct URL **or** choose result `N` from the latest search; deep results are supported.
  - `browser_view` — move the real viewport (`top`, `bottom`, `up`, `down`) and crop/enlarge the resulting screenshot.
  - `browser_find` — find a phrase on a long page, scroll straight to it, and return a screenshot with an amber outline around the match.
  - `browser_search_doctor` — version, installed browsers, consent state. Never launches a browser.
- **One-time user consent.** Before the first browser launch, DSH shows a real consent card. Subagents cannot approve it for the user. Approval is persisted locally; denial launches nothing; deleting the consent file revokes it.
- **Model guidance included.** A system-prompt section tells the model to prefer Browser Search over built-in web tools, open results by number, use `browser_find` to avoid blind scrolling, trust only visually readable content, and report captcha/paywalls honestly.
- **Beautiful, theme-aware preview.** The Client half registers custom `tool.call.toolview` cards for all four browsing tools with localized EN/RU labels, loading/error states, and an accessible lightbox.

## How it works

```
DSH model
   │  browser_search / fetch / view / find
   ▼
index.js (Host plugin) ── consent via ctx.userQuestions.ask
   │  JSON over stdin/stdout          │  PNG → ctx.attachments.saveImage → image block
   ▼                                  ▼
BrowserSearchHost.exe             DSH client.js
   │                               “Model view” preview card
   ├─ private non-displayed Windows desktop inside WinSta0
   ├─ ordinary installed Firefox/Edge/Chrome + dedicated normal profile (not incognito)
   ├─ UI Automation ValuePattern + posted Enter; ScrollPattern / ScrollItemPattern
   └─ PrintWindow capture + amber match annotation
```

No extension, CDP/DevTools port, injected JavaScript, page DOM scraping, network interception, VM, virtual display driver, external service, `SendInput`, or Win32 foreground activation is used. The browser never shares the user's profile.

## Install in DSH

Requirements: Windows 10/11 x64, an installed Firefox and/or Microsoft Edge (Chrome uses the same Chromium branch but is not yet tested on this machine), DSH `0.3.0-rc.4`.

1. Clone this repository.
2. Open DSH → **Plugins → Add plugin** and add the local directory [`plugins/browser-search`](plugins/browser-search). It includes a prebuilt native host and its C# source.
3. Enable **Browser Search** and start a new root-session request, for example: *“Search for the latest Artificial Analysis Intelligence Index and open the best source.”*
4. On the first browser call, approve the one-time consent card. The live preview appears in the tool card; click it to enlarge.

No npm dependencies are required at runtime. To rebuild the native host (disable the plugin first so Windows releases the running EXE):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1
```

## Consent and privacy

- Consent is requested through DSH's native question mechanism before the native host is started. Delegated subagents receive a clear refusal and cannot grant it.
- Approval is stored at `%DSH_HOME%\browser-search\consent.json` (normally `C:\Users\<you>\.dsh\browser-search\consent.json`). Delete that file to revoke; the next call asks again. Disabling/removing the plugin does not require editing profile files.
- The browser uses its own temporary profile without your history, cookies or logins. It is a normal profile, not Incognito.
- The browser is used for reading public pages. Logins, purchases, forms and downloads are intentionally outside its scope.

## Platform and status

**Alpha `0.3.0-alpha.1` — Windows only.** Verified on Windows 11 Pro 26300, DSH 0.3.0-rc.4, Firefox 162.0.1 and Edge 159.0.4402.55. Chrome is not installed here and remains untested. macOS/Linux adapters do not exist yet.

Known limits, stated plainly:

- **No literal Ctrl+V.** Windows shares one clipboard across desktops of a window station; a separate station has its own clipboard but its windows do not render and `SendInput` returns 0. Browser Search inserts text through the native `ValuePattern.SetValue` and posts Enter. Your clipboard is never read or changed, but this is not literal Ctrl+V.
- **Not invisible to the browser.** UI Automation is an OS accessibility interface; the OS/browser may observe its use. There are no automation flags, page scripts or CDP, and no captcha appeared in tested runs, but no permanent anti-bot guarantee is possible.
- **Raster zoom vs browser zoom.** The default 130% is genuine browser scale. `browser_view({zoom})` enlarges already captured pixels only.
- **`region` is relative to the current screenshot**, not full document height. Deep content is reached with `browser_find` and scrolling.
- **Preview visual check pending in this environment.** The Client bundle is loaded and all four toolview registrations are active in the running DSH. Computer Use access to the DSH window was denied, so no screenshot of the rendered preview card was taken. Host-side browser flows were exercised end-to-end through DSH before the consent gate; the new consent positive/negative paths are covered by the integration test and a real delegated-agent refusal.
- **Not yet published to npm.** The GitHub repository is the distribution point for this alpha; a packed tarball can be produced with `npm pack ./plugins/browser-search`.

See the detailed [Russian plugin README](plugins/browser-search/README.md) and [technical report](plugins/browser-search/docs/DETAIL.md) for the complete verified matrix and architecture.

## Test

The integration test uses a mock DSH answerer and its own temporary `DSH_HOME`; it never touches your real consent. It launches the real native host and Firefox, performs a Google search at 130%, scrolls, jumps to highlighted in-page text, confirms approval is asked once and persisted, then revokes and declines.

```powershell
node tests/consent-and-tools.mjs
```

Requires network access to Google and Firefox installed. See the tech report for separate native checks of Edge deep-result opening, direct URL fetch and page find.

## License

[MIT](LICENSE) © 2026 2kiss
