# Changelog

## Unreleased

Fixed Windows short-path compatibility for optional checkpoints: ordinary 8.3 directory aliases are accepted while real symlink/junction ancestors remain rejected. A dedicated regression reproduces the path form used by Windows CI runners.

Fixed client-induced verification resets across different queued read URLs. An active challenge now protects the whole browser session, including fresh reads; manually completed documents resume without an unnecessary reload or being returned as a different requested page. Browser attachment prefers readable forum tabs over stale challenges or HTTP error pages, inspecting at most eight forum candidates.

Removed lifetime request interception from the selected tab. Redirect protection is installed only around MCP-initiated navigation and removed on both success and failure. Current navigation events retain ownership of response evidence so an older challenge response cannot replace a later successful reload. Session status includes request/reuse counters and interception scope.

Added optional atomic session checkpoints for request pacing, Retry-After and document evidence across MCP reconnects. They contain only bounded local metadata, use a hashed browser endpoint identity, and restore document evidence only when URL and navigation time match. Metadata observation has a short deadline, unchanged checkpoints are not repeatedly written, and no cookies, headers or forum content are persisted. These changes improve session handling; they do not guarantee permanent Cloudflare admission.

## 0.1.0 - 2026-12-06

Initial source release with 14 stdio MCP tools, bounded public HTTP reads, dedicated Chromium sessions, explicit attachment to an existing Chromium/Thorium browser, same-origin session fetch and an optional isolated Camoufox runtime. Current Underc0de markup supports live board discovery, topic/post attribution, content continuations, source references, explicit AI labels, recent RSS and bounded board-title search.

Fixed session cleanup at stdio EOF and connection reuse when a selected forum tab closes. Native search preflights guest verification and uses the query limit and sort options observed in the live form. English/Polish setup, primary-source feature research, live acceptance evidence and a Node.js 22/24 CI matrix accompany the release.

Live stdio acceptance passes with the documented guest native-search restriction. Direct HTTP and fresh browser access remain session-dependent. See [validation](docs/validation.md) for exact evidence and limits.
