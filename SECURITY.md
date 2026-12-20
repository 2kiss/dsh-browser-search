# Security Policy

## Supported versions

Browser Search is prerelease software. Security fixes are made on `main`, currently version `0.3.0-alpha.7`. Older prereleases, including the published `v0.3.0-alpha.4` and `v0.3.0-alpha.3`, do not receive separate fixes. Users should build from the latest `main` or wait for a newer prerelease.

## Reporting a vulnerability

Do not open a public issue for a security problem. Use GitHub private vulnerability reporting:

1. Open the repository's [Security tab](https://github.com/2kiss/dsh-browser-search/security).
2. Click Report a vulnerability, or go directly to the [advisory form](https://github.com/2kiss/dsh-browser-search/security/advisories/new).
3. Describe the issue, the affected commit or version, your Windows, DSH and browser versions, reproduction steps and the expected impact. Attach logs or files only if they contain no personal data.

The report and discussion stay private until a fix is released or the maintainer agrees to disclosure. This is a volunteer project, so response times are not guaranteed. Please allow time for an assessment before publishing details elsewhere.

## Scope

In scope are flaws in this repository and its native host, for example:

- launching a browser without recorded consent, accepting consent from a subagent or writing consent outside `%DSH_HOME%\browser-search`;
- affecting the user's interactive desktop, focus, input queue or clipboard instead of the private desktop;
- reading or changing files outside the plugin's temporary folder, or executing page-controlled code in the native host or DSH process;
- leaving the private browser or temporary profile running after the plugin is disposed;
- returning files or screenshots other than the ones requested through the tools.

Out of scope are vulnerabilities in Firefox, Microsoft Edge, Windows or DeepSeek Harness itself; report those to their vendors. Captcha and anti-bot bypasses, page content accuracy, search ranking and the model's interpretation of page text are not security issues in this plugin. A page can contain instructions aimed at the model; treat that as untrusted content and report only a concrete failure of the plugin's isolation or tool boundaries.

Only test against systems and accounts you own or have explicit permission to use. Do not access other people's data, run denial-of-service tests against GitHub or third-party sites, or include real secrets and personal browsing data in a report.
