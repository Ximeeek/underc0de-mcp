# Changelog

## 0.1.0 - 2026-12-06

Initial source release with 14 stdio MCP tools, bounded public HTTP reads, dedicated Chromium sessions, explicit attachment to an existing Chromium/Thorium browser, same-origin session fetch and an optional isolated Camoufox runtime. Current Underc0de markup supports live board discovery, topic/post attribution, content continuations, source references, explicit AI labels, recent RSS and bounded board-title search.

Fixed session cleanup at stdio EOF and connection reuse when a selected forum tab closes. Native search preflights guest verification and uses the query limit and sort options observed in the live form. English/Polish setup, primary-source feature research, live acceptance evidence and a Node.js 22/24 CI matrix accompany the release.

Live stdio acceptance passes with the documented guest native-search restriction. Direct HTTP and fresh browser access remain session-dependent. See [validation](docs/validation.md) for exact evidence and limits.
