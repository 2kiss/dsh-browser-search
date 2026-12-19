# Browser Search: technical notes

Version `0.3.0-alpha.6`, Windows. This document describes how capture works and what the tools return. Installation and usage are covered in the [package README](../README.md). Russian translation: [DETAIL.ru.md](DETAIL.ru.md).

## Automatic capture

`browser_search` and `browser_fetch` use automatic mode by default. The host keeps the original saved by the browser's built-in command, together with its dimensions, format and engine identifier. The model receives the whole original only when both width and height are at most 2048 px.

When the page is larger than 2048 px on either side, the host returns one bounded tile: the rectangle `(0, 0, min(width, 2048), min(height, 2048))` from the saved original, at 1:1 pixels, as a separate PNG. The `image` object then contains `snapshot: true`, `autoSnapshot: true`, `selection: "auto-snapshot"`, the full `pageWidth` and `pageHeight`, `regionPixels`, `snapshotReason: "saved-page-exceeds-2048px"`, `nextSlice` and `remainingTiles`. The result text starts with `Browser snapshot (not the full page)`, followed by the page dimensions, the pixel range shown and the command for continuation.

Explicit `full_page: true` in search or fetch requests the whole screenshot regardless of size. It sets `selection: "explicit-full"` and `fullPage: true` and has no `snapshot` field. `full_page: false` requests a live viewport capture with the browser window frame. In `browser_view`, `full_page: true` returns the saved original in full, including parts already shown, and clears the continuation queue.

## Continuation queue

The cursor is stored in the native host as `nextContinuationX` and `nextContinuationY`, initially `-1`. After an automatic tile of a large page, the cursor points to the next tile. It is reset on a new search or navigation, when the browser closes, when capture fails and after the whole original has been returned explicitly.

`browser_view({ continuation: true })` takes the current coordinates, cuts `min(2048, width - x)` by `min(2048, height - y)` from the saved original, returns a PNG with `selection: "continuation"`, `snapshot: true` and `continuation: true`, and advances the cursor. Tiles are ordered row by row, left to right, then downward. For a page up to 2048 px wide they are `(0, 0)`, `(0, 2048)`, `(0, 4096)` and so on. For a page wider than 2048 px they are `(0, 0)`, `(2048, 0)`, then `(0, 2048)`, `(2048, 2048)` and so on. The final tile may be smaller than 2048 px in width or height.

Each result carries `regionPixels`, `pageWidth`, `pageHeight`, `nextSlice` (or `null`) and `remainingTiles`. While another tile exists, the text includes a line beginning `Next unseen part: browser_view({continuation: true})` with the exact pixel range. After the last tile it says `End of saved page: this was the final unseen tile`. Calling continuation again with no tiles left fails with `No unseen continuation tile remains`. Calls using `region`, `zoom` or `browser_find` do not move the cursor. `browser_view({})` with no arguments returns only the top bounded tile for a large page and never returns that page in full; if the queue is already empty, the result sets `allPartsAlreadyReturned: true` and reports that no unseen continuation remains.

No new capture is performed for `continuation`, `region` or `full_page: true`. All of them read the same `<temp>\shots\...-fullpage.png` or `.jpg` file, opened read-only. Tiles and regions are rectangular crops of the saved original, enlarged when `zoom` is present.

## Firefox: built-in Screenshot

1. In the temporary Firefox profile, `user.js` sets `browser.screenshots.folderList=2` and `browser.screenshots.dir=<temp>\shots\firefox-native`. `browser.uiCustomization.state` places the built-in `screenshot-button` immediately after the address bar, because by default it lives in the toolbar customization palette. The same file disables the first-run screen and telemetry.
2. The host finds the element with `AutomationId=screenshot-button` through UI Automation and invokes `InvokePattern.Invoke`. The built-in Screenshot panel opens.
3. The host waits for the enabled `AutomationId=full-page` button (Save full page, or its localized label) and invokes it. Firefox renders the full page image and opens its preview.
4. The preview is ready when it shows a row of four enabled, visible `moz-button` controls sharing `AutomationId=main-button`: retry, cancel, copy and download. The host picks the rightmost button in a row that has at least three buttons of equal height, so the interface language does not matter.
5. `InvokePattern.Invoke` on the download button starts saving. The file appears in the folder from `browser.screenshots.dir`. The host waits until its size stops changing, opens it exclusively, checks the PNG signature and dimensions through `System.Drawing.Image`, then moves it to `<temp>\shots\...-fullpage.png` without re-encoding. The clipboard is not used.

The profile also sets `browser.download.alwaysOpenPanel=false` and `browser.download.panel.shown=true`. Without them the built-in Screenshot opens the downloads panel; the first time it appears even with `alwaysOpenPanel=false` while `panel.shown=false`. An open panel interferes with the next Enter in the address bar: with no visible windows, Windows plays the system error sound. With these settings the panel does not appear.

For very large areas Firefox may call `drawSnapshot` in chunks while building its own canvas. That is an implementation detail of the browser's built-in command. The plugin host receives only the final file; it does not scroll the page for the capture and does not join rows.

## Microsoft Edge: built-in Web capture

1. The temporary Edge profile is stored in `<temp>\profiles\edge`. Before launch the host writes `download.default_directory` and `savefile.default_directory` in `Default\Preferences` to `<temp>\shots\edge-native` and sets `download.prompt_for_download=false`. The user's Downloads folder is not used.
2. Edge runs with `--lang=en-US`. The host expands the built-in menu button `AutomationId=view_1011` through `ExpandCollapsePattern.Expand`, finds the `MenuItem` named `Screenshot` and invokes `InvokePattern.Invoke`.
3. In the Web capture toolbar the host selects the `Capture full page` radio button by name or by `AutomationId=view_52561` through `SelectionItemPattern.Select`.
4. Edge builds the full capture and opens the Web capture editor. The host waits for the enabled `AutomationId=save_button_id` button. On a long article this takes several seconds.
5. The host clicks Save. Edge saves a JPEG into the folder from its profile. The host waits for a stable file, checks the JPEG signature and dimensions and moves the file to `<temp>\shots\...-fullpage.jpg` without re-encoding.
6. The host then invokes `AutomationId=close_button_id` and waits for the editor to close. The same Edge instance can now be used for the next navigation or search.

Width limit: on a local page with `width: 3000px`, Web capture saved a JPEG only 1277 px wide, the width of the visible area. On ordinary vertical pages Edge saves the full document height. Width and height of every original are checked the same way. UI Automation timeouts and retries are expressed in milliseconds in the host; the total request budget is slightly under 5 seconds. On a failure or timeout the native host closes the private browser instance so the next call does not run into a stuck editor.

## Tool results and attachments

`present()` in `index.js` reads the file whose path the host returned and passes its bytes to `ctx.attachments.saveImage`. Attachment names are `browser-search-snapshot.png` or `browser-fetch-snapshot.png` for an automatic tile, `browser-view-continuation.png` for a continuation, `*-fullpage.png` or `*-fullpage.jpg` for a whole original, and `browser-view.png` for a region. `mediaType` is taken from the actual file format, not from the extension.

`resultSummary` builds the text part. For a tile, the first line starts with `Browser snapshot (not the full page)`; for a continuation it starts with `Browser snapshot continuation (not the full page)`. The following text gives the format and size of the returned PNG, the pixel range, the full page size, the source command and the next step. An explicit whole original states that it was requested with `full_page: true`; an automatic one states that the page fits the 2048 px limit. `browser_search_doctor` and `ping` report `defaultCapture: "auto"`, `snapshotLimitPx: 2048` and the list of supported full-page commands for Firefox and Edge. The client part in `client.js` parses this text and shows the browser, dimensions, format and a badge such as `Not the full page` or `Next unseen tile` in the caption. Clicking the image opens the attachment the model received in a lightbox.

## Isolation and limits

The native host starts the browser on a separate non-displayed desktop inside `WinSta0`. It does not use the user's profile, desktop focus or clipboard, `SendInput`, CDP or DevTools, extensions, injected scripts, virtual machines or display drivers. Input and navigation go through UI Automation: `ValuePattern.SetValue`, `InvokePattern.Invoke`, `SelectionItemPattern.Select`, `ExpandCollapsePattern.Expand`, `ScrollPattern` and `ScrollItemPattern`. Enter is posted as a window message. UI Automation is in principle visible to the browser and the operating system.

If the `BrowserSearchHost.exe` process exits or is restarted while the plugin is still loaded, `NativeHost` in `index.js` discards the dead child process. Pending requests fail, and the next call starts a new host. Cancellation through `AbortSignal` rejects the wait immediately and leaves no tool call hanging.

Only installed Firefox and Microsoft Edge are supported. The plugin evaluates and crops the file the browser actually saved, so it cannot promise a full capture of a horizontally overflowing page when Edge saved only the window width. Very long pages can also hit the limit of the browser's built-in command.

## Tests

`tests/client-model.mjs` is a fast test with no browser or GUI. It loads the real client factory with a stubbed module loader and checks tool registration, locale key parity, placeholder interpolation, parsing of current and legacy result text, row summaries, captions and preview geometry. The client view keeps support for result wording recorded by earlier releases.

`tests/consent-and-tools.mjs` is an integration test. It starts a local HTTP server with a wide page, uses a temporary `DSH_HOME`, a mock consent answerer and a mock attachment receiver, and never writes the real user's consent. It calls the registered tools and checks:

- registration of the five tools, version `0.3.0-alpha.6`, automatic mode and absence of unsupported browsers from the schemas, descriptions and system guide;
- that the doctor reports state without launching a browser or asking for consent;
- Firefox on tall live search results: the default result is only a tile of the first 2048 px of a taller original, marked not the full page; continuation covers the rest of the page without gaps or overlap; tiles differ; continuation after the last tile fails;
- Firefox: a `region` read with enlargement, `browser_find` with an amber outline and an unchanged saved original;
- Firefox: a short `example.com` page returned whole by default, then no unseen continuation;
- Firefox: explicit `full_page: true` on Wikipedia, after which `browser_view({})` returns only the bounded top tile;
- Firefox: a wide local page whose original exceeds 2048 px, with the right-hand tile starting at x=2048 and no repeated columns;
- Edge: a tall Wikipedia page whose PNG tile is cut from the native JPEG, continuation and `region` reading the same file, and explicit `full_page: true` returning the original JPEG without re-encoding;
- Edge: a second capture in the same browser instance after the Web capture editor closes;
- invalid combinations of `continuation` with `region`, and continuation after the whole original was returned;
- consent asked once, persisted, revoked by deleting the file, and refusal that writes nothing.

The integration test needs Windows, installed Firefox and Edge, and network access. Google and Wikipedia can change markup or page dimensions, so the live assertions may need updating. For the `browser_find` check the test takes a word from the title of the first live result instead of relying on a fixed word in Google output.
