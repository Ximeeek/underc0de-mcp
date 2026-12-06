# Validation record

Observation date: **2026-12-06**. These are independent project observations, not statements issued by Underc0de.

## Unattended native HTML acceptance

The optional local FlareSolverr v3.5.2 backend passed the [real child-process stdio HTML acceptance](html-solver-validation.json): **15 passed checks**, one explicit SMF guest-search restriction, one skipped search continuation and no unrun checks. It discovered 75 public directory entries and verified native board pagination, attributable topics/messages, recoverable content windows, references, bounded board-title search and RSS without an operator click or a personal browser profile. Provenance is `solver_html`; actual forum HTTP status remains unknown because Selenium's helper status is synthetic.

A [separate automatic-fallback check](html-solver-auto-validation.json) verifies `auto` recovery with an intentionally unavailable ordinary-browser endpoint and no official API client. The normal browser stays unstarted. The Windows launcher was exercised against the hash-verified official archive, then reused its ready loopback helper. Docker's pinned v3.5.2 manifest was verified as available; the container itself was not run on this Docker-free machine.

**217 offline tests pass**, with no failures or skips, including solver transport regressions. TypeScript checking/build and the production dependency audit pass. The API acceptance was repeated independently and still passes all 22 checks. Package dry-run checks include the solver module, MCP example and Compose deployment, with no profiles, cookies, local captures or release archives. See [deployment details and source references](unattended-html.md). Earlier acceptance sections below retain their original scope.

## Current browser-free API acceptance

Version 0.2.0 adds six API tools, bringing discovery to 20 tools. The [final real stdio report](public-api-validation.json) passes **22 checks**, with **25 tool calls: 16 successful and nine intentionally rejected**. API diagnostics count **eight network requests and seven cache hits** separately; one cached request belongs to the expected cross-topic message rejection. There were zero unexpected tool errors and no stderr diagnostics. An intentionally unusable CDP endpoint remained unused: no browser or browser profile was created.

The test reads two independently addressed topics, compares opening author/time metadata with the list, verifies exact message selection and a second source-markup window, enlarges a prefix without claiming pagination, and searches one 100-title API window. A live selector comparison and a synthetic regression prevent repeated upstream windows from becoming false board membership or independent coverage. See [the official API contract and its limitations](official-api.md). API success does not establish native HTML/RSS availability, exhaustive research or a statistical availability estimate.

## Current local acceptance

**199 offline tests passed**, with no failures or skipped tests, after the API integration and review. TypeScript checking, compilation and `check-api` also passed. The CLI content check returned HTTP 200 topic evidence while its configured browser endpoint was intentionally unusable. The production dependency audit reported zero vulnerabilities. The package dry run includes `dist/public-api.js` and excludes browser profiles, cookies, session locks and checkpoints.

The additional API regressions cover strict MIME base64/UTF-8, IDs/UTC dates, exact selection, original mixed source-markup recovery, unverified board scope, bounded title search, cache/coalescing, cooldowns, fixed anonymous POSTs, redirects, response-byte caps and timeouts even when a mocked transport ignores abort. Unsupported HTTP success statuses are never relabeled as HTTP 200 evidence. An offline early-failure stdio run also verified that the acceptance reporter counts only one exercised API tool and leaves 19 checks `not_run`, rather than claiming all six API tools were covered after an interruption. The published successful report remains the separate, actual-content run above.

## Historical browser-session acceptance

**163 offline tests passed**, with no failures or skipped tests, on Windows with Node.js 24.18.1. The initial release passed 136; the session-reliability follow-up adds 27 checks. The suite exercises fixed-origin URL validation, response budgets/timeouts/redirects/cooldowns, memory bounds, browser ownership and cleanup, optional runtime isolation, parser semantics on **synthetic** fixtures, content windows and real child-process stdio MCP clients. Protocol checks discover all 14 tools, the resource and prompt without network access or browser startup.

Regression checks cover closing the selected forum tab without leaking a CDP connection, preserving an attached browser, reusing a Camoufox context, and completing asynchronous transport cleanup when stdin closes. TypeScript checking and source compilation passed. A clean `npm ci` succeeded; the production dependency audit reported **zero vulnerabilities**.

The follow-up also verifies session-wide challenge preservation across queued URLs, correct target selection after manual verification, bounded ready-tab preference, temporary redirect interception, successful-response precedence over an older challenge response, Retry-After restoration across MCP instances, document-identity checks, checkpoint limits/atomic replacement, and bounded optional metadata observation. The independent review's reproduced response race, failed-tab selection and unbounded metadata wait have regression coverage. The package dry run includes the compiled checkpoint module and excludes local session files. These checks do not measure challenge frequency on the live site.

```sh
npm ci
npm run check
npm test
npm run build
node dist/cli.js doctor
npm audit --omit=dev --audit-level=high
```

The GitHub CI workflow runs the offline checks on Node.js 22 and 24 on Linux and Windows, with a separate production dependency audit. Those jobs do not connect to the operator's browser or read the forum. Local Windows results alone do not establish the result of a remote CI run.

The separate `Manual anonymous HTTP acceptance` workflow runs only on explicit dispatch and probes anonymous HTTP from its GitHub runner. It has no operator browser/profile. Cloudflare can legitimately block that workflow; its outcome must not be substituted for local browser-session acceptance. No scheduled live crawler is enabled.

## Historical live stdio acceptance

The actual child-process MCP acceptance run completed with **documented native guest-search restrictions**, using an explicitly attached Thorium session on loopback CDP and ordinary same-origin browser fetch. The operator manually completed the renewed Cloudflare verification before this run. The machine-readable [live report](live-validation.json) retains check outcomes, counts, timestamps, actual response statuses and transport evidence without post bodies or session data.

| Observed check | Result and scope |
| --- | --- |
| MCP initialization | All 14 tools discovered; research resource, prompt and offline planner worked. |
| Public directory | 75 board entries discovered from real forum content. This is a dated navigation sample. |
| Board listing and continuation | 40 topics on the selected page and 40 on its native next page at offset 40. Page size is not assumed globally. |
| Topic and exact post | Two messages parsed; an exact message permalink resolved to the requested ID. |
| Long-content recovery | A second 100-character window started at returned content offset 100. |
| Batch and references | Bounded comparison retained source evidence; 10 inert references were returned without fetching external URLs or executing code. |
| Board-title search | XSS query matched two titles among 40 distinct topics on one board page. `exhaustive=false`, `titleOnly=true`, `nativeFullTextSearch=false`. |
| Native search | `SEARCH_VERIFICATION_REQUIRED` returned before query submission. This is a restriction, never a search result. Native continuation was explicitly skipped. |
| RSS | Three recent entries read with HTTP 200 and UTF-8. This is a recent window, not an archive. |
| Stdio and cleanup | No diagnostics polluted stdout; normal disconnect released the owned session lock. The attached browser remained running. |

Run live acceptance deliberately with the same configured browser access path:

```sh
npm run test:live
```

Set `UNDERC0DE_LIVE_REPORT` to an explicit output file to save a metadata-only report. The script discovers current boards/topics instead of using fixed sample IDs and records blocked, restricted, skipped and not-run steps separately. Required access or parser failures exit nonzero. Native guest verification is an accepted, explicit restriction only because the bounded live title-search check also runs; it is not native-search success.

## Search form and evidence limits

The actual advanced native search form was independently read with HTTP 200 on 2026-12-06 at 11:11 UTC. Its query input declared `maxlength=100`; sort options included `id_msg|desc`, `id_msg|asc` and `num_replies|desc`. The MCP schema and URL builder now match those values. Official SMF source corroborates their names. Native query execution, result sorting and native search pagination remain **unverified** beyond the guest verification requirement.

AI labels were separately observed in real source markup: `.inner > .u0ia-tag` and `.u0ia-chip[title="Generado por IA"]`. Parser regression fixtures are synthetic reproductions of those structures; the live smoke sample does not guarantee an AI-labeled result on every run. Missing labels remain `unknown`.

`fresh=true` bypasses this MCP's cache and requests revalidation. It does not disable an upstream feed cache or guarantee instantaneous publication visibility. Displayed timestamps preserve an unknown timezone; no server timezone or universal page-size default has been established.

## Access history and renewal

Native Node fetch and Python urllib returned HTTP 403 with `cf-mitigated: challenge` for the tested forum routes. Initial fresh managed Chrome and Camoufox attempts also returned verification. A previously readable Thorium session subsequently required another manual verification during continuation. After the operator completed it, the attached session passed the content-level checks above.

No challenge document is used as a successful board, post, search or RSS result. Live access depends on the selected browser/profile, current controls and actual permissions. The successful session does not guarantee admission for a new profile or every network. Historical failed HTTP/API probes remain failed probes; they are not substituted for the successful forum reads. See [access research](access-research.md) and [feature research](feature-research.md).

## Session reliability follow-up: currently blocked live access

The separate [follow-up report](session-reliability-validation.json), recorded at **2026-12-06 11:41 UTC**, used the saved local Codex attachment configuration with the rebuilt server. Real child-process stdio initialization discovered all 14 tools, the resource/prompt/offline plan passed, and disconnect released the session lock. Actual directory access returned **`BROWSER_NOT_ATTACHABLE`**; 13 downstream checks were explicitly not run. The live command exited nonzero as expected for blocked acceptance.

The configured local browser endpoint was unavailable during both a direct diagnostic connection and the saved-configuration CLI check. This outcome establishes neither a new Cloudflare loop nor readable forum content. No personal browser was launched, restarted or closed. The earlier successful content-level run is preserved separately above; it is not reused as proof that the current connection works. Source-backed conclusions and rerun prerequisites are in [session reliability](session-reliability.md).

## Packaging and publication

The public source repository includes TypeScript, the lockfile, synthetic tests, English/Polish setup, configuration examples, research sources and the metadata-only live report. `npm ci` builds the distribution through the prepare script. Local configuration, credentials, browser profiles, temporary page captures and node_modules are excluded from Git and package contents. The npm package file allowlist includes only the built distribution, documentation, license, changelog and portable examples.

Public GitHub source is the installation route. No npm registry publication, hosted proxy or automatic global MCP configuration change is implied.
