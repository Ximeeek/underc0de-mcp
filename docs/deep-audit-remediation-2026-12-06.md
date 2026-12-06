# Deep-audit repairs — 6 December 2026

This document tracks the findings in the fresh three-server deep audit, distinct from earlier audits whose IDs were reused. All six Underc0de findings are addressed in source and covered by regression tests.

| Finding | Resulting behavior |
| --- | --- |
| F01 — author tooltip contamination | Displayed names exclude the observed hidden profile tooltip and accessibility-only descendants. Visible nested formatting, profile URLs and explicit AI markers are preserved. |
| F02 — code-language badge contamination | Code comes from its genuine code child, excluding language/copy/line-number controls. Plain `pre`, ordered-line, highlighted and quoted formats remain supported. Content windows reconstruct the extracted source exactly. |
| F03 — RSS source completeness | Each received description is identified as `rss_excerpt`, with unknown original completeness, independent local truncation, unknown AI provenance, and `read_post` recovery coordinates. Friendly or message-only URLs do not acquire fabricated numeric topic IDs. |
| F04 — root-directory aliases | The data directory is validated as absolute before normalization; the same canonical path drives root rejection and subsequent path checks. Windows slash, dot-segment, drive-root and UNC share-root spellings are rejected. Dedicated paths remain accepted. |
| F06 — cancellation and aggregate deadlines | Actual MCP cancellation signals reach forum orchestration and every transport. Queued work can be removed, active local I/O is aborted, and coalesced subscribers remain isolated. Admission-time deadlines cannot be extended by later subscribers. Compound operations use one shared budget and preserve explicit partial coverage and continuation. |
| F07 — hidden Spanish citations | Observed Spanish member-only placeholders are counted alongside the English form. Authentication actions are separate navigation metadata, never substituted for unknown citation destinations. `extract_references` exposes missing-citation status per message. |

## Reading partial results

The tool budget is capped at 70 seconds, leaving room before a 90-second host deadline to serialize accumulated evidence. Backend budgets include queue residence, pacing, retries and response bodies. Configured backend timeouts can impose a shorter bound. Cancellation and deadline errors remain typed rather than appearing as empty successful research.

For `search_board_titles`, inspect `coverage.interrupted` and `coverage.interruption`. Resume at `coverage.nextBoardOffset`; `coverage.unvisitedPageOffset` identifies the interrupted page. Completed page counts and source metadata describe only pages actually read. The scan remains title-only and non-exhaustive.

For `read_topics`, preserve each successful or failed item and follow `coverage.nextTopicIndex` / `coverage.unvisitedTopics` when interrupted. An interrupted input must be retried before moving to later inputs. Native full-text search shares one budget across its verification preflight and results read.

Cancelling an MCP request stops the MCP's queue, local HTTP request/stream or browser read. Browser cancellation preserves explicitly attached browsers. The FlareSolverr `request.get` protocol has no remote cancellation command: its temporary browser remains helper-owned and is bounded by the outbound solve timeout and the helper's cleanup. A disconnected HTTP request is not evidence that the helper browser stopped instantly.

## Verification

Run the deterministic suites and build from this checkout:

```sh
npm run check
npm test
npm run build
```

The final full suite passes **264/264 tests**, with TypeScript checking and the distribution build also passing. `tests/fidelity.test.ts` contains 14 regressions for the observed author/code markup, exact source recovery, RSS provenance/recovery, localized placeholders and authentication-link separation. `tests/config-paths.test.ts` has four tests covering canonical roots, Windows/UNC variants, dedicated-directory acceptance and attached-profile boundaries without creating directories.

`tests/cancellation.test.ts` uses actual SDK requests and controlled backends; these tests do not rely on an upstream outage. They exercise queue removal, active fetch/body cancellation, coalesced peers, deadlines, composed reads and browser lifecycle cleanup. Independent original-audit harnesses and live stdio reads are retained in a separate repair-evidence directory, preserving the original audit's evidence.

Source repairs are committed as `470a9b2` (F04), `d416594` (F01/F02/F03/F07), `233a8ff` (the observed F07 signup alias) and `94c4d62` (F06 and reference-output hidden-citation coverage). The 18 cancellation regressions include late body/context cleanup, isolated operation budgets, cancelled startup and delayed navigation cleanup. Identical reads coalesce when their known operation budgets are compatible; a shorter caller budget cannot terminate a longer-lived peer.

Fresh live stdio reads on 6 December 2026 confirmed clean displayed authors, YAML ending at `por_defecto: denegar` with its explicit AI marker retained, RSS excerpt/recovery metadata, and a three-page title scan finishing in 42.083 seconds. The first hidden-citation replay exposed the template's `action=signup` alias; a follow-up source fix and regression were committed, then both the exact-message and reference-extraction live replays passed with all three unavailable citations reported. Server stderr was empty. The failed initial replay is retained alongside the successful retest.

The original independent harnesses now pass all 278 configuration boundaries, 166 compiled fault/content/API/browser controls and 1,073 protocol/schema controls across the three servers. Native content reassembly recovered 5,941 windows exactly, with 160 invalid Unicode split offsets rejected. These counts describe their stated deterministic fixtures, not a production reliability percentage.

Live access remains dependent on the upstream. An explicit member-only link or guest-verification requirement stays visible; these fixes do not invent the locked destination or establish an authenticated session.
