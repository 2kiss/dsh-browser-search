# Browser Search for DSH

Windows plugin for DeepSeek Harness. It drives a real installed Firefox, Edge or Chrome and returns screenshots to the model. This release is an alpha.

Status `0.3.0-alpha.3`: the viewport screenshot path and tools work. A proper full-page screenshot is **not implemented**. The stitched full-page prototype from `0.3.0-alpha.2` was removed. It required hacks around sticky headers and side rails, repeated content on other sites, and was not a browser screenshot.

## Current behaviour

- `browser_search` opens Google at 130% browser scale and returns a PNG of the current viewport plus numbered results from the accessibility tree, including results below the visible area.
- `browser_fetch` opens a direct URL or numbered search result and returns a viewport PNG.
- `browser_view` scrolls the live viewport (`top`, `bottom`, `up`, `down`), crops the current screenshot with `region` percentages, or enlarges pixels with `zoom` 1 to 4.
- `browser_find` searches the current page through its accessibility tree, scrolls to a match, and outlines it in amber on a viewport screenshot.
- `browser_search_doctor` reports host version, installed browsers and consent state.

At this revision screenshots still include the browser window frame. Cropping to page content existed only in the removed full-page build and is not in `alpha.3`.

## Why full-page is missing

The stitched method is deleted. It resized nothing but joined several viewport captures. Google's fixed icon rail repeated down the image; a site-specific crop was added, which is unacceptable. Other fixed headers, cookie dialogs, chat widgets, lazy loading and carousels cause the same class of errors. No amount of tuning makes a stitched viewport image equivalent to a full-page screenshot.

A real full-page image needs the browser's own rendering command. Firefox, Edge and Chrome expose different native interfaces. Some usable full-page capture features live in DevTools or automation protocols that this project forbids. The native screenshot routes available without CDP, extensions or page scripts have not been implemented or verified yet. Until then the plugin makes no full-page claim.

## Consent and isolation

The first browser call asks the user through `ctx.userQuestions.ask`. Subagents cannot approve. Approval is stored in `%DSH_HOME%\browser-search\consent.json`; deleting it revokes access. A denial saves nothing.

The native host runs the browser on a private non-displayed desktop inside `WinSta0`, with a separate temporary normal profile. It does not use the user's focus, clipboard or browser profile. No extension, CDP port, injected JavaScript, VM or virtual display driver is used. Input uses UI Automation `ValuePattern` plus posted Enter. Literal Ctrl+V is not implemented and the user's clipboard is untouched.

Chrome is not installed on the test machine and is untested. Only Windows is supported. No captcha appeared in test searches, which does not guarantee it never will.

## Install and test

Add `plugins/browser-search` in DSH Plugins and enable it. Start a root-session request that needs a web search. The first call opens the consent card in Russian.

```powershell
node tests/consent-and-tools.mjs
```

The test uses a mock UI answerer and temporary `DSH_HOME`. It needs Firefox and access to Google. It checks one-time consent, persistence, revocation, search, live scroll and highlighted in-page find.

Build the native host only while the plugin is disabled:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1
```

See [technical notes](plugins/browser-search/docs/DETAIL.md). License MIT.
