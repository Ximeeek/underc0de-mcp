# Access research and transport evidence

Verification date: **2026-12-06 (UTC)**.

**Later API result:** the [official dashboard read API](official-api.md) returned actual topic/message data after including the required `board`/`topic` fields. The [browser-free MCP acceptance](public-api-validation.json) passes without a browser. Board scope and native pagination remain unverified/unsupported; this is a separate access path, not a claim that browser challenges were eliminated.

The [session reliability investigation](session-reliability.md) documents the sibling-MCP comparison and an earlier unavailable browser endpoint. Subsequent [Thorium](access-recovery-validation.json) and [Chrome](chrome-stable-validation.json) checks reached a real challenge. Older results below remain dated evidence for those individual paths.

## Historical direct HTTP observations

The following are direct transport observations from the development machine, not claims that every network or browser receives the same response. Requests were sequential and spaced by at least 1.6 seconds. Python `urllib.request` and Node.js native `fetch` both encountered a Cloudflare challenge. No challenge solver, proxy, stealth browser, CAPTCHA service, login, or token manipulation was used.

| Route tested | Observed response | What this establishes |
| --- | --- | --- |
| `https://underc0de.org/foro/` | HTTP 403, `cf-mitigated: challenge` | A plain anonymous HTTP fetch cannot currently read the forum home from this machine. |
| `/foro/index.php` | HTTP 403, `cf-mitigated: challenge` | The native entry point is also protected. |
| `/foro/index.php?action=search` | HTTP 403, challenge | Native search availability could not be established. |
| `/foro/index.php?action=search2;search=xss` | HTTP 403, challenge | This candidate SMF query route was not validated as usable search. |
| `/foro/index.php?action=.xml;type=rss2;limit=3` | HTTP 403, challenge | This candidate SMF feed route was not validated as a working public RSS feed. |
| `https://underc0de.org/robots.txt` | HTTP 403, challenge | Crawling directives could not be read; absence of a directive was not established. |
| `/foro/robots.txt` | HTTP 403, challenge | This alternate probe did not expose crawling directives either. |
| `https://underc0de.org/sitemap.xml` | HTTP 403, challenge | A public sitemap could not be verified. |
| `https://www.underc0de.org/foro/` | HTTP 403, challenge | The alternate hostname did not provide readable content. |

The response declared `text/html; charset=UTF-8`, displayed `Just a moment...`, and asked for JavaScript and cookies. This describes the **challenge document**, not the forum's own content encoding. The `cf-mitigated` header is a stronger challenge signal than merely finding a Cloudflare script in normal forum HTML. Cloudflare documents that header in its [challenge-response detection guide](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/).

## Consequences for the MCP

A challenge must produce an explicit access diagnostic. Its HTML must never be parsed as an empty board, zero search results, a valid forum post, or a successful RSS response. A blocked transport does not establish whether the requested forum resource exists.

The client should keep HTML decoding, route validation, parsing, and tool semantics separate from transport access. An explicitly configured browser connection can read pages only if that ordinary browser session can already access them. Browser mode must preserve the same fixed-origin, read-only route restrictions and return a clear diagnostic when a challenge is present; it must not claim to solve access controls.

At the initial direct-HTTP stage, search pagination, forum pagination defaults, numeric board IDs, message permalink resolution, RSS limits, timestamp timezone, native quota, and hidden-link behavior required content-level verification. Later browser-session observations are recorded separately below. Do not import elhacker.net's IDs, Windows-1252 query encoding, pagination steps, selectors, or RSS assumptions merely because both sites may use related forum software.

## Evidence limits

No public API contract or API-key requirement was independently established during these direct HTTP checks. A search-engine result or inferred SMF route is not proof of an official API. Likewise, the lack of a discoverable MCP result is not proof that none exists.

No account was created, no credentials were requested, and no post or message was submitted. These checks do not grant permission for unrestricted crawling or redistribution. Operational pacing is a client safeguard, not a quota promised by the forum operator.

Descriptions of AI-written posts, AI summaries, translation layers, topic tags, or link restrictions must come from independently observed page markers. They must not be inferred from author names or carried over from another forum.


## Working access path: explicitly attached Thorium

Later on **2026-12-06**, the operator reported that Underc0de already loaded correctly in their ordinary Thorium session and explicitly approved a restart with a loopback debugging port. After that approved restart, reading the existing forum tab through CDP returned an actual 130,446-byte UTF-8 DOM titled `Foro Underc0de: hacking ético, seguridad informática y programación`. The root document contained native board containers such as `div#board_205.up_contain` and their public SEO links; it was not a Cloudflare challenge document.

This observation supersedes the earlier lack of native DOM evidence, while preserving the historical plain-fetch failures. It establishes a working **session-specific** access path. It does not prove anonymous access from every network, admission of a fresh managed profile, or successful native search/RSS/pagination. Full stdio acceptance results are maintained in [validation.md](validation.md); no all-pass claim follows from this root DOM alone.

The saved root DOM was inspected locally, outside the repository; author lists, cookies, profile contents and complete forum pages are not published as fixtures. The implementation operator subsequently read board 205 at `https://underc0de.org/foro/seguridad-en-servidores/` with HTTP 200 and UTF-8 through that session.

### Board identities observed in the native directory

The identifiers below came from actual `id="board_ID"` containers and the displayed board links in the root DOM. Their research priorities are editorial, and future sessions should discover the live directory again.

| ID | Displayed name | Public SEO URL |
| --- | --- | --- |
| 205 | Seguridad web y en servidores | `https://underc0de.org/foro/seguridad-en-servidores/` |
| 259 | Hacking | `https://underc0de.org/foro/hacking/` |
| 13 | Bugs y Exploits | `https://underc0de.org/foro/bugs-y-exploits/` |
| 152 | Seguridad | `https://underc0de.org/foro/seguridad/` |
| 247 | Zona Webmaster | `https://underc0de.org/foro/programacion-web-247/` |
| 85 | Base de Datos | `https://underc0de.org/foro/base-de-datos/` |
| 219 | Front-end | `https://underc0de.org/foro/jquery/` |
| 81 | Back-end | `https://underc0de.org/foro/php/` |
| 75 | Python | `https://underc0de.org/foro/python/` |

The `jquery` and `php` slugs are historical URL identifiers; their displayed names are Front-end and Back-end. Slugs alone must not define the topic's current language/framework scope.

### Explicit attachment contract

`UNDERC0DE_CDP_ENDPOINT=http://127.0.0.1:9222` attaches only to an already running, explicitly selected local Chromium-family browser. Endpoint syntax is strict: loopback `127.0.0.1`, a valid port, no credentials/query/fragment, and a validated browser websocket returned by the local debugging endpoint. An explicit `ws://127.0.0.1:PORT/devtools/browser/ID` is also supported. Nonlocal endpoints and arbitrary CDP URLs are rejected.

As an alternative, `UNDERC0DE_ATTACH_PROFILE_DIR` points to the exact existing profile/data directory exposing `DevToolsActivePort`. It is mutually exclusive with `UNDERC0DE_CDP_ENDPOINT`; both attachment modes are incompatible with the Camoufox engine. This option only locates an already running browser's endpoint: it does not copy a profile or launch that personal browser. MCP's own data/lock directory must remain outside the attached profile.

Session metadata identifies this mode as `browserOwnership: attached`. The server never starts, restarts, closes or replaces the personal browser and never copies its profile or exports cookies. `close_session`, process shutdown and errors detach the MCP connection; ownership takes precedence over keep-alive settings. The user starts and stops the debugging browser themselves. Before a manual restart, save unfinished forms and enable the desired tab/session restoration. Only restart after explicit approval.

`UNDERC0DE_BROWSER_FETCH=true` is the default. Once a readable same-origin forum document exists, supported reads can use ordinary browser-session fetch with the browser's existing session, preserving the returned HTTP status and provenance. Fixed-origin route validation still applies; this is not an arbitrary URL fetcher. Authentication and challenge pages remain explicit failures rather than empty results.

### Other access paths remain distinct

Initial fresh-profile managed Chrome and Camoufox attempts remained challenged. The optional Camoufox wrapper now requires its prepared model before launch and excludes default addons, so its provisioning is explicit; this does not establish that Camoufox gains access to Underc0de. The successful attached Thorium session is the observed access path.

The Underc0de-linked dashboard API investigation found real public source code but no working topic response: the reachable service health endpoint returned `ok`, while two known read-oriented list POSTs returned a proxy error reporting upstream HTTP 400. See [the immutable source and measurement record](feature-research.md#additional-primary-source-investigation-underc0de-linked-github-projects). That unsuccessful API lead is not substituted for the working same-origin browser evidence.


## Later content-level observations in the authorized session

The live implementation operator subsequently confirmed the following samples on 2026-12-06. These measurements concern actual site content, not the earlier challenge documents:

| Surface | Observed evidence | Limit of the observation |
| --- | --- | --- |
| Public directory | 75 entries: 56 native IDs and 19 child-board slug links | Public navigation snapshot only; not a private-board count or stable future total. |
| Board 205 | 40 topic rows; native next offset 40 | Observed board pagination, not a globally guaranteed page size. |
| Exact messages | Topic 27283/messages 95234 and 146105 | Exact target resolution in this session; not whole-topic coverage. |
| AI-labeled content | Topic 56418/message 169391; `.inner > .u0ia-tag > b` displays `Generado por IA`; board title has `.u0ia-chip[title="Generado por IA"]` | Labeling uses the explicit source marker. Missing labels remain `unknown`, never a claim of human authorship. |
| Recent RSS | HTTP 200, UTF-8, three items | Bounded recent window, not full history/search. |
| Guest native search form | HTTP 200 with visible `search_vv` question/CAPTCHA inputs, including `search_vv[q][4]` | Readable form does not establish permission to search. |
| Ordinary operator search submission without verification | Returned native form validation errors | Verification was not solved; this is not a successful search or zero-match result. |

The production native-search method now reads the real form first. If verification is still required, it raises `SEARCH_VERIFICATION_REQUIRED` with `suggestedTool: search_board_titles` before submitting the native query. That behavior does not claim to automate the human step. Formal stdio acceptance of the updated tool set is recorded separately in [validation.md](validation.md).

The added title-scan alternative reads at most three pages of one selected board and matches only their titles. Its result identifies `method: bounded_board_title_scan` and explicitly states `exhaustive: false`, `nativeFullTextSearch: false`, `titleOnly: true`. It includes scanned page sources/counts, distinct topics, omitted matches and the next unread board offset. Native verification failure and a bounded title scan are different outcomes; the latter must never be labeled global full-text search.

## Completed stdio acceptance and session renewal

The continuation run on 2026-12-06 encountered a new Cloudflare verification in the previously readable Thorium session. The operator completed that step manually; the MCP then read real forum content through an actual child-process stdio client. This demonstrates both a working access path and the need to report session expiry honestly. It does not establish challenge-free access for a new profile.

The complete acceptance report is stored as metadata only in [live-validation.json](live-validation.json). Directory discovery returned 75 entries, two board pages each returned 40 topics, exact-message/content continuation and inert-reference checks succeeded, the bounded XSS title scan returned two matches from 40 distinct topics, and RSS returned three items. Native search returned the expected `SEARCH_VERIFICATION_REQUIRED`; its continuation was skipped explicitly. No native query result was inferred from this restriction.

The real advanced search form was also inspected at 11:11 UTC: its query field had `maxlength=100` and sorting used `id_msg`/`num_replies`. The MCP now uses those observed values. The check exposed no credentials or form-token values and did not submit or answer a verification question.
