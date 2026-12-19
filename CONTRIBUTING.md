# Contributing to Browser Search

Issues and pull requests are welcome. This project is an alpha Windows plugin that drives installed browsers through their own interfaces, so reports from real machines are especially useful.

## Code of conduct

Participation is covered by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Technical criticism is fine; personal attacks are not.

## Reporting bugs

Search [existing issues](https://github.com/2kiss/dsh-browser-search/issues) first. If a new report is needed, use the bug report form and include:

- Windows version, DSH version and plugin version from `browser_search_doctor`.
- Browser name and version. Only Firefox and Microsoft Edge are supported.
- The exact tool call, for example `browser_fetch({ "url": "https://example.com", "browser": "firefox" })`.
- What you expected and what happened instead. For screenshot problems, state whether the issue is in the screenshot itself, its caption or the DSH client card.
- Relevant text output or error messages. Screenshots may contain private page data, so redact them before posting.

Do not report security vulnerabilities in a public issue. Follow [SECURITY.md](SECURITY.md).

## Feature requests

Open an issue describing the problem you want to solve and the workflow where it matters. Changes that add a new browser, bypass captchas or paywalls, inject page scripts or collect browsing data are outside the project scope.

## Development setup

Requirements:

- Windows with PowerShell.
- A current Node.js release and npm. The DSH side has no runtime dependencies.
- Firefox and Microsoft Edge installed for the integration test. The unit test needs neither browser nor a GUI.
- DSH `0.3.0-rc.4` or newer for manual testing in the host application.
- The .NET Framework 4.x compiler included with Windows for building the native host.

Commands are run from the repository root:

```powershell
node tests/client-model.mjs
node tests/consent-and-tools.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File plugins/browser-search/native/build.ps1
```

Disable the plugin before rebuilding `native/BrowserSearchHost.exe`: Windows locks a loaded executable, so the compiler cannot overwrite it. Commit the source and the rebuilt executable together when changing native code.

`tests/consent-and-tools.mjs` launches real browsers and visits live pages. It uses a temporary `DSH_HOME` and a mock consent card, so it must never write to the user's real consent file. If a live page changes layout, update the assertion rather than weakening the check.

## Pull requests

Open pull requests against `main`. Keep each change focused and explain the reason in the description.

Before submitting:

- Run `node tests/client-model.mjs` and `node --check plugins/browser-search/index.js`.
- Run the integration test on a Windows machine with both browsers. State the browser versions and what was tested manually.
- If tool result text or its structure changes, update `plugins/browser-search/client.js`, the client test and the integration test together.
- If behavior changes, update `README.md`, `plugins/browser-search/README.md`, both files in `plugins/browser-search/docs/`, the locale files and `package.json` where affected. English is the primary documentation language; Russian translations live next to the English files with the `.ru.md` suffix.
- Write comments and documentation in plain language. Explain why a non-obvious decision was made instead of restating the code. Avoid decorative formatting and promotional wording.
- Keep existing code style: two-space indentation and no semicolons in JavaScript, four-space indentation in C#. Use ASCII punctuation in source comments.

No contributor license agreement or commit sign-off is required. By contributing, you agree that your changes are licensed under the MIT License.
