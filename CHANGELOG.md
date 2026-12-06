# Changelog

## Unreleased

Fixed all six Underc0de findings from the fresh three-server deep audit of 6 December 2026: displayed-author and code fidelity, RSS excerpt provenance and exact recovery, canonical data-directory root rejection, end-to-end cancellation and shared operation deadlines, and Spanish member-only citation detection. Authentication navigation is separated from source references, including the observed `action=signup` route. Interrupted multi-page and batch reads preserve evidence with explicit continuation. Added real SDK, controlled transport/browser and source-fidelity regressions. See [deep-audit repairs](docs/deep-audit-remediation-2026-12-06.md).

Fixed research-audit findings F01/F10/F11/F12: native evidence truncation now shares Unicode scalar-boundary rules with API source windows; split continuation starts fail explicitly; prompt guidance recognizes HTTP/browser/solver availability; supported helper HTTP errors preserve sanitized timeout/failure semantics; and initialization, CLI and default User-Agent versions derive from the package manifest. Added reconstruction, aggregate-budget, metadata, stdio and helper-diagnostic regressions. See [repair details](docs/audit-remediation.md) and [operational configuration](docs/unattended-html.md).

Added an unattended native-HTML transport through a configured loopback FlareSolverr-compatible helper. `UNDERC0DE_TRANSPORT=solver` reads rendered HTML directly; `auto` recovers HTTP admission failures through the helper when `UNDERC0DE_HTML_SOLVER_URL` is configured, without starting the normal browser or requiring `auth`. Explicit browser challenges can use the same fallback. API tools remain independent.

Solver reads retain the native parsers and exact source citations with `solver_html` provenance. Requests are serialized, paced, byte/deadline/cache bounded and restricted to existing public forum read routes. Helper cookies, driver errors and synthetic Selenium HTTP status are not exposed as evidence. Each solve uses a temporary helper-owned browser. Added regression coverage, a pinned optional Compose deployment and an MCP configuration example.

## 0.2.0 - 2026-12-06

Added six preferred browser-free tools backed by the official read-only dashboard API: actual-content status, dated offline board context, topic windows, discussion/message reads with exact IDs and recoverable mixed source markup, and a bounded title scan. No browser, cookies, login, API key, solver or proxy service is required by these tools. The original 14 HTML/browser tools remain available unchanged.

Discovered that the upstream API ignores native offsets and does not establish board filtering: different selectors, including an invalid ID, returned identical complete windows. Results preserve `requestedBoardId` only as provenance, keep `boardFilterVerified: false`, never multiply coverage across selectors, and do not claim complete topics. MIME base64/UTF-8 decoding, fixed read-only POST endpoints, byte/time/cache bounds, cooldowns and sanitized failures have offline regressions.

Added `check-api`, `test:live:api`, an API-first research guide/prompt, and a sanitized real child-process acceptance report. The final live test passed 22 checks: 25 tool calls comprised 16 successes and nine expected rejections, with eight network requests and seven separately counted cache hits. Two distinct topic IDs returned distinct messages with matching opening author/time metadata. No browser or browser profile was created. These bounded observations are not a 99% availability claim. See [API evidence](docs/official-api.md) and [live report](docs/public-api-validation.json).

Fixed Windows short-path compatibility for optional checkpoints: ordinary 8.3 directory aliases are accepted while real symlink/junction ancestors remain rejected. A dedicated regression reproduces the path form used by Windows CI runners.

Fixed client-induced verification resets across different queued read URLs. An active challenge now protects the whole browser session, including fresh reads; manually completed documents resume without an unnecessary reload or being returned as a different requested page. Browser attachment prefers readable forum tabs over stale challenges or HTTP error pages, inspecting at most eight forum candidates.

Removed lifetime request interception from the selected tab. Redirect protection is installed only around MCP-initiated navigation and removed on both success and failure. Current navigation events retain ownership of response evidence so an older challenge response cannot replace a later successful reload. Session status includes request/reuse counters and interception scope.

Added optional atomic session checkpoints for request pacing, Retry-After and document evidence across MCP reconnects. They contain only bounded local metadata, use a hashed browser endpoint identity, and restore document evidence only when URL and navigation time match. Metadata observation has a short deadline, unchanged checkpoints are not repeatedly written, and no cookies, headers or forum content are persisted. These changes improve session handling; they do not guarantee permanent Cloudflare admission.

## 0.1.0 - 2026-12-06

Initial source release with 14 stdio MCP tools, bounded public HTTP reads, dedicated Chromium sessions, explicit attachment to an existing Chromium/Thorium browser, same-origin session fetch and an optional isolated Camoufox runtime. Current Underc0de markup supports live board discovery, topic/post attribution, content continuations, source references, explicit AI labels, recent RSS and bounded board-title search.

Fixed session cleanup at stdio EOF and connection reuse when a selected forum tab closes. Native search preflights guest verification and uses the query limit and sort options observed in the live form. English/Polish setup, primary-source feature research, live acceptance evidence and a Node.js 22/24 CI matrix accompany the release.

Live stdio acceptance passes with the documented guest native-search restriction. Direct HTTP and fresh browser access remain session-dependent. See [validation](docs/validation.md) for exact evidence and limits.
