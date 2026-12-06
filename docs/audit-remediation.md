# Research audit repairs

The 6 December 2026 research audit's Underc0de code findings are covered by focused regressions:

| Finding | Repair | Regression coverage |
| --- | --- | --- |
| F01 | Shared scalar-boundary helpers preserve UTF-16 source coordinates in native/API message windows, code, quotations, snippets, labels, attributions and bounded research queries. A supplied offset inside a surrogate pair fails explicitly. | Exact text/code/quote reconstruction, EOF, split starts, per-item and aggregate boundaries, zero/one-unit remaining budgets, parser labels, RSS, search and serialized MCP payloads. |
| F10 | The published research prompt checks native HTTP/browser/solver access and explains that `solver_html` needs no normal browser session. | Actual stdio prompt retrieval asserts the solver contract and excludes the stale browser-only sentence. |
| F11 | Supported helper HTTP error envelopes retain sanitized solve-timeout/solve-failure semantics; unsupported errors never become content. | HTTP 200/400/408/500/504 timeout/error fixtures, privacy canaries, cache exclusion and rejection of success envelopes on failed HTTP responses. |
| F12 | MCP initialization, CLI version and the default User-Agent use the package manifest as their single version source. | Manifest/User-Agent identity, preserved explicit User-Agent overrides and actual stdio initialization. |

F07 is operational: select `auto` with a configured local helper for unattended fallback when an optional CDP endpoint is unavailable. The [deployment guide](unattended-html.md) documents the settings, restart requirement, deadlines and explicit browser-mode semantics. Repository code does not rewrite global client settings or assume that opening a normal browser establishes admission.

Native guest full-text search verification, missing optional runtimes, upstream API board-filter uncertainty and finite source windows remain explicit external constraints. These are represented by typed failures or coverage metadata rather than fabricated success or an assertion of universal correctness.
