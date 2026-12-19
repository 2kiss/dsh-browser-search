# Browser Search for DSH

Windows plugin for DeepSeek Harness. It drives an installed browser on a private, non-displayed Windows desktop and returns screenshots to the model. This is an alpha release.

Version `0.3.0-alpha.4` returns genuine full-page screenshots from the installed browsers. The host does not stitch viewport captures.

## How full-page capture works

- **Firefox** uses its built-in Screenshot command. The plugin puts Firefox's ordinary toolbar button in the dedicated profile, opens its native screenshot UI through UI Automation, invokes **Save full page**, waits for the native preview, and invokes **Download**. Firefox renders and saves the complete document as PNG.
- **Microsoft Edge** uses its built-in Web capture. The plugin opens **Settings and more → Screenshot → Capture full page**, waits for the native preview, and invokes **Save**. Edge renders and saves the complete document as JPEG into the profile's configured download directory. The plugin moves that file into its own temporary folder and closes the editor.

No CDP/DevTools, extension, injected page script, headless browser, virtual machine, virtual display driver or shared clipboard is involved. UIA and normal browser profile preferences are used. The full-page PNG/JPEG is produced by the browser; the plugin only relocates and returns that file.

## Tools

- `browser_search` searches Google and returns a full-page PNG in Firefox or JPEG in Edge, plus numbered results from the accessibility tree, including off-screen results.
- `browser_fetch` opens a URL or a numbered result and returns a full-page PNG in Firefox or JPEG in Edge. Pass `full_page:false` for the older viewport capture.
- `browser_view` without `scroll` crops the saved browser full-page image using `region` percentages relative to the whole page and optional `zoom` 1–4. Cropping reads the saved native file; it does not recapture or assemble the page. With `scroll` (`top`, `bottom`, `up`, `down`, `pages`) it moves the live viewport and returns a viewport screenshot including the browser frame.
- `browser_find` scrolls to a live page match and outlines it in amber on a viewport screenshot. The saved full-page image remains available to `browser_view`.
- `browser_search_doctor` reports host version, installed browsers, native full-page capabilities and consent. It does not launch a browser or request consent.

Chrome is not installed on the test machine. No native full-page command was verified for Chrome, so it is not claimed. `full_page:false` gives a viewport capture there. Only Windows is supported.

## Verified on this machine

- Firefox 162: live Google search returned a native PNG 1445×2754. The saved image was cropped to a 1387×661 region at 1.2× enlargement without another browser capture. `browser_find("Bullish")` still highlighted the text on the live viewport and left the 2754px saved page intact.
- Firefox 162: the Wikipedia article *Web browser* was saved by the built-in command as PNG 1445×7836.
- Edge 159: the same article was saved by Web capture as JPEG 1277×7153. A stripped region was read from that saved file as a 1277×858 PNG.
- Edge 159: a second capture in the same browser instance, Google search for `OpenAI`, returned native JPEG 1277×3682 and 19 accessible results.
- `node tests/consent-and-tools.mjs` passed all of the above through the registered plugin tools with a mock DSH answerer, including one-time consent, persistence, revocation, viewport fallback and denial.

Tall images may be normalized by DSH when shown as one attachment. The original browser-saved file stays in the host's temporary folder during the session; `browser_view` crops and enlarges that original. Very large pages remain subject to the browser's own native capture limits. Edge's output format is JPEG as chosen by Edge.

## Consent and isolation

The first browser call asks the user through `ctx.userQuestions.ask`. Subagents cannot approve. Approval is stored in `%DSH_HOME%\browser-search\consent.json`; deleting it revokes access. A denial saves nothing.

The native host runs the browser on a separate non-displayed desktop inside `WinSta0` with a temporary ordinary profile. It does not use the user's desktop focus, clipboard or browser profile. When the plugin is disposed, its host is closed and its temporary profile and screenshots are removed. UI Automation can be visible to the browser and Windows. No captcha guarantee is made.

## Install and test

Add `plugins/browser-search` in DSH Plugins and enable it. The first root-session call shows the consent card in Russian.

```powershell
node tests/consent-and-tools.mjs
```

The integration test uses a temporary `DSH_HOME`, needs Windows, network access, Firefox and Microsoft Edge. It does not write the real user's consent.

Build the native host while the plugin is disabled, because Windows locks a running EXE:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1
```

See [technical notes](plugins/browser-search/docs/DETAIL.md). License MIT.
