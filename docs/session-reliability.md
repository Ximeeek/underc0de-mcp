# Session reliability investigation

Observed and implemented on **2026-12-06**. This document distinguishes client defects, documented platform behavior and current access evidence. It does not claim challenge-free access.

## Findings and implemented changes

The comparison used the author's local `unknowcheats-mcp` implementation as engineering evidence, not as proof that another forum's access policy applies to Underc0de. Its transferable elements were retaining the selected browser/profile, leaving the normal browser network stack alone, and checkpointing pacing across MCP processes. Forum identifiers, successful engine trials and permission assumptions were not transplanted.

| Finding in the Underc0de client | Change | Regression evidence |
| --- | --- | --- |
| Pending verification was protected primarily when the next requested URL matched the current or pending URL. A different queued read could navigate the same tab away. | Treat current-document verification as a session-wide barrier before fetch or navigation. Preserve the document for manual completion, including fresh and queued reads. | Different board/topic/search requests all return `CHALLENGE_REQUIRED` with zero new navigations, fetches or route installations. |
| The selected tab had a lifetime `page.route('**/*')` handler. Playwright documents that routing disables HTTP cache. | Install the redirect guard only around MCP-initiated `goto`; remove it in `finally`. Leave ordinary browser-session fetch and manual verification without this handler. | Guard present during navigation; absent after success, failure and challenge. Foreign and account-action redirects still abort. |
| Browser attachment selected the first matching forum tab, even if another tab was already readable. | Examine at most eight supported forum candidates, including available navigation HTTP status, and prefer a readable document. | A ready tab wins over a stale challenge or a readable-looking 503 page. Unrelated tab content is not read. |
| An older `goto` response could overwrite the newer successful response observed during a normal challenge reload. | Keep current-document evidence owned by the navigation-response listener. | A later HTTP 200 remains ready even when `goto` returns its earlier 403 response. |
| Browser cookies persisted, but MCP request pacing and Retry-After existed only in process memory. | Save bounded optional metadata atomically. Restore pacing only for the same hashed browser endpoint; restore document evidence only when URL and navigation time also match. | A reconnect respects the prior 429 cooldown before another network read. Another browser or reloaded document cannot inherit stale challenge evidence. |
| Optional metadata observation could wait indefinitely on a frozen renderer. | Bound metadata observation to 500 ms and skip unchanged checkpoints. Required DOM reads retain the configured request deadline. | A stalled metadata evaluation does not hold a successful fetch, subsequent cache hit or shutdown indefinitely. |

Removing lifetime interception corrects a documented browser-cache side effect. It is **not a controlled measurement proving that routing caused Cloudflare's challenge**, and the new tests do not claim a measured reduction in challenge frequency. Similarly, changing engines is not evidence that Underc0de will admit a new profile.

## What the primary sources establish

The following official documentation was retrieved on 2026-12-06. These are platform facts; the operator's actual zone settings remain unknown.

| Primary source | Engineering consequence |
| --- | --- |
| [Playwright: `page.route`](https://playwright.dev/docs/api/class-page#page-route) | Routing disables HTTP cache. Interception should not stay enabled throughout a person's attached session. The documentation also notes service-worker limitations; a route handler is not an unrestricted browser security boundary. |
| [Cloudflare: Challenge Passage](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/challenge-passage/) | A successful challenge sets `cf_clearance`. The documented default passage is 30 minutes, with an operator-configurable lifetime. Passage does not apply to rate-limiting rules. The MCP cannot extend that server-side policy. |
| [Cloudflare: Clearance](https://developers.cloudflare.com/cloudflare-challenges/concepts/clearance/) | Clearance is visitor/device-specific, and stronger challenge requirements can supersede earlier clearance. Precursor can invalidate clearance before cookie expiry. Cookie presence or a future expiry is not proof that the next request will be accepted. |
| [Cloudflare: Detect a Challenge Page response](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/) | `cf-mitigated: challenge` identifies challenge responses, including fetch/XHR. Challenge responses contain HTML even if XML or another type was requested. The existing typed access error remains distinct from empty forum results. |
| [Cloudflare: JavaScript Detections](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/) | JavaScript detection is separate from interstitial challenges. It runs on HTML page views and needs an HTML request before injection. An already readable normal document is the appropriate context for same-origin reads; the client must not infer that every challenge-platform script means verification failed. |
| [Cloudflare: Supported browsers](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/) | Browser versions, extensions and network/user-agent overrides can affect challenge compatibility. Modified engines have limited support; automation frameworks are not supported for solving production challenges. No fingerprint patches or automatic challenge interaction were added. |
| [Cloudflare: Challenge solve issues](https://developers.cloudflare.com/cloudflare-challenges/troubleshooting/challenge-solve-issues/) | Repeated verification can involve connectivity, blocked JavaScript, browser compatibility or detection errors. The client should preserve the verification page and provide an actionable result rather than repeatedly navigating it. A diagnostic subrequest failure alone does not prove the entire challenge failed. |
| [Cloudflare: Challenge Pages and API compatibility](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/) | Challenge HTML is not a machine-readable API response and cannot complete normally inside fetch/XHR. An operator-provided API or operator-integrated pre-clearance is a separate deployment decision, not a hidden client-side setting. |

No verified public Underc0de API contract was established by this investigation. Earlier API probes and their limits remain in [access research](access-research.md). They are not relabeled as a working fallback.

## Local metadata and observability

`session-checkpoint.json` lives only in the configured local data directory. Its schema contains version, SHA-256 browser identity, canonical public document URL, `performance.timeOrigin`, HTTP status/source, challenge flag, request timestamp, cooldown and optional pending read URL. Public search URLs can contain research terms; keep this local metadata private. It contains no content archive, cookie values, headers, endpoint URL, browser-profile path or form tokens.

The implementation validates types, allowed routes, timestamps, browser identity and a 16 KiB byte budget. It ignores corrupt or mismatched files and rejects linked/unsafe paths. Writes use a restricted exclusive temporary file and atomic replacement. Failure to read/save metadata is optional, and a timed-out observation cannot later publish a checkpoint. Unchanged cache hits do not repeatedly evaluate the renderer or rewrite the file. Abrupt process termination before a checkpoint is written can still lose the latest timing change.

The first cross-platform CI run exposed a Windows-specific path issue: `realpath` expands ordinary 8.3 aliases such as `RUNNER~1`, so comparing its text to the configured directory incorrectly disabled checkpoints. The corrected validation checks each ancestor's actual file type instead. Short aliases are accepted; real symlinks and junctions, including ancestors of an otherwise ordinary directory, remain rejected. A Windows alias roundtrip and linked-ancestor regression cover this distinction.

`session_status.activity` reports process-lifetime counts for explicit navigations, browser fetches, existing-document reads, content-cache hits and challenge-blocked reads. Counters are operational evidence, not a clearance guarantee. `checkpointRestored` means matching browser metadata was loaded; it does not imply that document evidence matched, or that the forum is readable or the account signed in. `httpStatus` and its source remain separate from DOM-based readiness and navigation-control authentication evidence.

## Validation and current boundary

The regression suite uses synthetic pages and actual local MCP child processes; it does not automate a human-verification widget. The full suite, type check, build and production dependency audit are recorded in [validation](validation.md). Historical successful forum acceptance remains in [live-validation.json](live-validation.json), with its original date and scope.

During this change, the browser endpoint in the existing local Codex configuration was unavailable. A direct diagnostic connection and a `check` executed using that saved configuration returned `BROWSER_NOT_ATTACHABLE`. The MCP did not launch a replacement, close or restart a personal browser, change its profile, or report forum content as read. A separate [follow-up live report](session-reliability-validation.json) records the current blocked run without overwriting the earlier successful run.

To repeat live acceptance, start the explicitly selected browser yourself with the documented loopback debugging setup, open the forum, finish any normal manual verification, then run `npm run test:live` with the same attachment configuration. A still-required human step remains a typed restriction. Native guest-search verification is a separate forum requirement even when topic reads work.

The implemented changes address identified client failures and improve recovery. They cannot establish the requested absolute condition that Underc0de will **never** display another verification. That would require an access arrangement controlled by the site operator.
