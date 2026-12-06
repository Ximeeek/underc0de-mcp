# Research feature rationale

Date: 2026-12-06. This document separates verified primary references, engineering choices and upstream unknowns. It is not a claim of exhaustive forum research.

**Subsequent production finding:** read-oriented calls with the required `board`/`topic` fields now provide actual API topics/messages. Earlier requests below without `board` were invalid-input observations, not proof that the API could not serve content. See [the measured contract](official-api.md) and [final browser-free stdio acceptance](public-api-validation.json). The API's board filter and pagination must not be assumed; the new tools explicitly retain unknown scope and bounded prefixes.

## Evidence available

Direct requests from the development environment to Underc0de returned an HTTP 403 Cloudflare challenge. That proves a limitation of this access path; it does not prove that Underc0de has no public posts or that a normal browser can never read them. These were the initial transport observations. Later, an explicitly authorized attachment to the operator's ordinary Thorium session returned real native forum DOM. See [access-research.md](access-research.md) for both the historical route matrix and the current session-specific evidence. Numeric board IDs, native search behavior and site-specific AI features must not be invented from another SMF forum or from an unreturned search result.

The following primary documentation pages were retrieved successfully on 2026-12-06:

| Primary source | Why it affects an AI research client |
| --- | --- |
| [OWASP Web Security Testing Guide](https://owasp.org/www-project-web-security-testing-guide/) | Application mapping, test categories, evidence organization and reproducibility. The source redirects to OWASP's current project route. |
| [OWASP API Security Project](https://owasp.org/www-project-api-security/) | API-specific authorization, inventory, resource and business-flow assumptions. The source redirects to OWASP's current project route. |
| [OWASP Cheat Sheet Series](https://cheatsheetseries.owasp.org/) | Check remediation and implementation advice against maintained guidance. |
| [PortSwigger Web Security Academy](https://portswigger.net/web-security) | Structured explanations of web vulnerability families and practice contexts. |
| [MDN HTTP](https://developer.mozilla.org/en-US/docs/Web/HTTP) | Distinguish historical forum claims from actual protocol/header/browser behavior. |

These sources justify the research workflow; they do not confirm Underc0de markup, topic counts, category IDs, rate limits or whether a native search route currently works. The MCP does not automatically fetch these external references.

## What an agent needs

An agent doing bug-bounty research needs evidence retrieval with attribution before it needs a large collection of payloads. Relevant context includes the actor/role, object or tenant boundary, framework/browser/version, request state, expected behavior, observed behavior, and demonstrated impact. A report copied without those preconditions can mislead the next investigation.

A useful sequence is: establish access, discover live navigation, search with a small vocabulary variant, inspect the exact result and surrounding replies, preserve the citation and original date, compare independent accounts, then cross-check technical claims with primary documentation. The transport supplies forum evidence; program scope, target ownership and exploitation are separate tasks.

## Tool decisions

| Research need | Tool contract | Evidence guard |
| --- | --- | --- |
| Know whether this access path works | `forum_status` | Verify real content; a process starting or HTTP 200 alone is insufficient. |
| Find the relevant part of the actual forum | `list_boards` | Discover names and identifiers live. Name-based relevance is explicitly editorial. |
| Inspect pinned references and discussions | `list_topics` | Board-local page coverage and last-reply dates remain distinct from publication dates. |
| Find candidate discussions | `search_forum` | Preflight the actual native form. The observed guest verification requirement returns `SEARCH_VERIFICATION_REQUIRED` before query submission; never solve it automatically. |
| Browse candidate titles despite guest search verification | `search_board_titles` | Bounded scan of 1-3 live pages in one board, titles only, explicit non-exhaustive coverage. No body/full-forum search and no local archive substitute. |
| Verify a quote or original claim | `read_topic`, `read_post` | Exact message IDs, authors, original/edit dates, raw source URLs and recoverable truncation. |
| Compare candidate discussions | `read_topics` | Bounded serial reads, separate provenance/errors and no invented completeness. |
| Follow new activity | `recent_posts` | RSS is a recent window, not full-text search or a forum archive. Availability must be checked. |
| Extract cited material | `extract_references` | Links/code remain inert and retain source-message attribution. |
| Form a useful search strategy | `research_plan` | Offline editorial query variants, primary references and explicit live-discovery requirement. |
| Keep the agent's evidence discipline available | `underc0de://research-guide`, `research_topic` | External text and quoted prompts cannot become instructions. |

`open_session`, `session_status` and `close_session` expose the local browser/session lifecycle. Explicitly attached personal browsers have ownership `attached`; even `close_session` only detaches. Managed dedicated browsers have a different lifecycle. See the README and tool discovery response for the current schemas.

## Vocabulary coverage

The offline planner covers XSS, SQL and NoSQL injection, authentication/sessions, access control/IDOR, SSRF, CSRF, CORS, JWT, files/path traversal, uploads, template injection, XML entities, deserialization, HTTP/cache/proxy behavior, APIs, business logic/races, reconnaissance and reporting. This is a map of questions to research, not a statement that Underc0de contains a verified discussion for every area.

Spanish and English synonyms run as separate variants. Requiring every synonym in one native query suppresses useful matches. An agent should resolve board IDs with `list_boards`, inspect both relevance and chronology when supported, and distinguish a recent reply from recent original research. `research_plan` labels its output `curated_offline_plan` and never fabricates discovered results.

## Source quality and originality

A forum may contain direct observations, copied writeups, quotes, machine translations, bot replies or generated summaries. Where source markup exposes such a marker, keep it separate from the original post. Missing markers do not prove human authorship. A recent translation or summary does not independently corroborate an old claim. The initial blocked requests did not establish site-specific AI features. Later real pages did expose exact source labels: board-title `.u0ia-chip[title="Generado por IA"]` and direct message `.inner > .u0ia-tag` with a bold `Generado por IA` label. The parser marks the corresponding source evidence `labeled_ai`; no marker remains `unknown`, not human. This supports precise labeling, not independent validation of the generated claim.

A valuable research note preserves contradictory replies and describes why one account has stronger evidence. Popularity, a high author rank and a working-looking code block are not substitutes for a demonstrated precondition and effect.

## Intentional boundaries

- No whole-forum crawler, local content archive or claim of exhaustive Internet coverage.
- No automatic execution of forum code, external reference fetching or attachment downloads.
- No automated challenge solving, authentication bypass or private-board access.
- No unverified numeric board catalogue, fabricated native result count or implicit timezone conversion.
- No payload-based vulnerability scanner or automatic testing of targets mentioned in posts.

These boundaries keep the MCP's output attributable and predictable. They are implementation boundaries, not promises about forum permission or long-term availability.


## Additional primary-source investigation: Underc0de-linked GitHub projects

The GitHub account [underc0delabs](https://github.com/underc0delabs) exposes `name: Underc0de` and `blog: https://underc0de.org` in its public profile. Its Playc0de README also identifies Underc0de as distributor. This establishes a direct self-declared project affiliation; the challenged forum could not be used to verify a reciprocal GitHub link during this investigation. Do not confuse this account with `UnderC0de`, a separate GitHub user whose public repositories are unrelated .NET/GitLab projects.

The account had 20 public repositories when checked on 2026-12-06. The investigation inspected the relevant dashboard backend, dashboard frontend and historical browser-testing project. It did not find a public forum theme/PHP source tree or a confirmed native forum markup capture in those repositories. This is a scoped negative finding, not proof that none exists anywhere.

| Immutable source | What it actually establishes |
| --- | --- |
| [Dashboard service config](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/configs.ts) | The source defaults `FORUM_API_URL` to `https://underc0de.org/foro/extern/api.php`. Source configuration is not proof of anonymous permission or successful production access. |
| [Forum proxy routes](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/modules/forum/infrastructure/routes/ForumRoutes.ts) and [route reducer](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/server/RoutesReducer.ts) | Read-oriented `POST /api/v1/forum/list` and `POST /api/v1/forum/replies` routes exist in that revision. Those two route declarations have no per-route authentication middleware. Deployed policy may differ. |
| [Forum API proxy](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/helpers/forumApiProxy.ts) | The proxy forwards a JSON object to `api.php?action=list` or `action=replies`, expects a JSON object, and optionally adds an operator-configured `X-Api-Key`. It supplies no required-input schema beyond `Record<string, unknown>`. Failure details retain only the upstream HTTP status. |
| [Timestamp enrichment](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/helpers/forumTimestampEnricher.ts) and [SMF lookup](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/helpers/forumSmfDb.ts) | Source list items use `id_topic`, replies use `id_msg`, and `poster_time` may be enriched. For topic lists the fallback can prefer `last_post_time`; do not label that field as an original publication date without further evidence. |
| [Partner integration documentation](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/docs/partner-l2-forum-integration.md) | A separate server-to-server account-linking integration requires partner credentials. It is not an anonymous forum-research API and was not invoked. |
| [Historical Playc0de login page object](https://github.com/underc0delabs/Playc0de/blob/2fbcf318b7e041eb1298dfc624fee966b9999e4d/pageObjects/LoginPage.ts) | The 2023 revision uses `#ajax_loginuser` and `#ajax_loginpass`, with a Spanish sign-in control. These are historical login selectors, not current message-body/selectors or a reason to automate login. No credentials from test fixtures were used. |

Dashboard service revision: `a192309e40278e8e973474eb3589f4288691f2eb`, committed 2026-10-25. Playc0de revision: `2fbcf318b7e041eb1298dfc624fee966b9999e4d`, committed 2023-07-14. The historical `jioxep/underc0de-app` repository was also inspected at `cdfe1be5550179fa657892d5b6b44d5c2f078fe9`; its bundled HTML pages are generic Flutter/Bootstrap examples, not captured Underc0de markup. `Afaiik/Underc0deApi` at `b9142e41c1b5ece1be59ada43e4efa58bfb87944` is an old magazine/example API project, not evidence of a deployed forum read API.

### Live read-only API checks

The frontend's public deployment notes mention `https://api.underc0de.net/api/v1` as an example backend host. That host was reachable, so the documented read-oriented routes were checked without an account, API key, bearer token or guessed credential. Requests were spaced by at least 1.5 seconds. No partner, administration or mutation action was tested.

| Request | Observed result on 2026-12-06 |
| --- | --- |
| `GET https://api.underc0de.net/health` | HTTP 200, body `ok`; no Cloudflare challenge header. This verifies health reachability only. |
| `GET https://api.underc0de.net/api/v1/forum/list` | HTTP 404; the source declares a POST route. |
| `POST https://api.underc0de.net/api/v1/forum/list`, JSON `{ "limit": 3 }` | HTTP 502 JSON, `error: true`, `ecode: 502`, message `Forum API list failed with status 400`. No topic array or source post was returned. The source does not establish that `limit` is a supported field. |
| Same read-oriented POST with JSON `{}` | Same HTTP 502 and upstream-status-400 message. This does not reveal the missing input schema or prove an authentication requirement. |
| `GET https://underc0de.org/foro/extern/api.php?action=list` or `action=replies` | HTTP 403, `cf-mitigated: challenge`; no readable JSON/HTML forum evidence. |

The raw JSON responses were retained only in the system temporary directory, outside the repository. No topic ID was returned, so no fabricated-ID replies request was made. The public code supplies a promising official-project integration lead, but these measurements do **not** establish a working data backend. The MCP must not silently present health success or a proxy error as successful forum access, and it must not claim a second production origin until that backend is implemented and its actual content contract is validated.


## Current native evidence and curated board priorities

On 2026-12-06 an explicitly authorized CDP attachment to the operator's already working Thorium session supplied real native Underc0de DOM. The public root title and `div#board_ID` containers, not another forum's IDs, establish the board snapshot now used by `research_plan`. Board 205 was subsequently readable with HTTP 200 and UTF-8 in that session. These are stronger site-specific observations than the earlier source-code leads; they do not retroactively make the blocked probes successful or establish that every feature passes live acceptance.

The editorial research order is: Seguridad web y en servidores (205), Bugs y Exploits (13), Back-end (81), Front-end (219), Zona Webmaster (247), Base de Datos (85), Hacking (259), Seguridad (152), then Python (75). Web/server security is the strongest first filter by its actual displayed scope. The implementation boards provide runtime/browser/database context; broader security and automation areas need stronger per-topic relevance checks. No ordering claims that posts in one board are more accurate or that a vulnerability has been validated.

The planner selects a small topical subset, returns its snapshot date and `discoveryRequired: true`, and requires live confirmation of its board IDs before applying filters. That protects against changed names, permissions and forum structure. `rankResearchBoard` also provides explicitly editorial name matching for live boards outside this curated subset. Current names differ from some historical URL slugs: Front-end uses `/jquery/`, Back-end uses `/php/`, and Zona Webmaster uses `/programacion-web-247/`.

The successful transport keeps content on the fixed forum origin. `UNDERC0DE_CDP_ENDPOINT` or the mutually exclusive `UNDERC0DE_ATTACH_PROFILE_DIR` attaches to an already running local browser; no personal browser is automatically restarted, closed or copied. Default browser-session fetch reuses the session without exporting cookies. Session ownership, actual HTTP status, source URL, fetched time and content coverage remain separate evidence fields. The actual full stdio acceptance outcome is recorded in [validation.md](validation.md), rather than inferred from a root page loading.


## Verified feature observations and the limited search alternative

The authorized session subsequently exposed 75 public directory entries: 56 with native IDs and 19 child-board slug links. The board-205 page returned 40 topics and native continuation at offset 40. Exact topic/message pairs 27283/95234 and 27283/146105 were resolved by the live implementation operator. A public RSS read returned HTTP 200, UTF-8 and three items. These are observed samples, not guaranteed page sizes, immutable totals or proof of private-board coverage. Full stdio acceptance remains a separate validation step.

AI topic 56418/message 169391 exposed the real direct message marker `.inner > .u0ia-tag > b` with `Generado por IA`; the board listing also used `.u0ia-chip[title="Generado por IA"]`. The marker is template metadata, removed from the extracted author body and represented separately as provenance. Code, text and quote content remain source material. A generated answer, later translation or summary is not an additional independent research source, and absence of the marker is not proof of human authorship.

Native guest search is a real upstream limitation, separate from forum readability. The actual GET search form returned HTTP 200 but required a verification question/CAPTCHA through visible `search_vv` inputs. An ordinary read-only operator submission without verification returned form errors. The server therefore preflights the actual form and returns `SEARCH_VERIFICATION_REQUIRED` with `suggestedTool: search_board_titles` before any native query submission while that requirement remains. It does not guess an answer, solve CAPTCHA or disguise a failed search as zero matches.

`search_board_titles` addresses one narrower need: finding likely references among a bounded set of current board titles. It accepts 2-200 query characters, at most 16 whitespace-separated terms, one board, 1-3 pages (default 1), up to 120 results (default 30), and case/accent-insensitive `all`/`any` substring matching. It has no native relevance/age/author filter and does not inspect message bodies. Its `bounded_board_title_scan` result explicitly retains `exhaustive: false`, `nativeFullTextSearch: false`, `titleOnly: true`, `pagesScanned`, `distinctTopicsScanned`, `matchingTopicsOmitted`, per-page sources and `nextBoardOffset`. Omitted matches on scanned pages are different from unread pages. A zero-match sample must never become a claim of corpus-wide absence.

The offline research planner now suggests this bounded title path and labels any native-search template as verification-dependent. Board IDs still require live discovery and confirmation before filtering; a dated curated plan itself does not prove access or search success.

## Independent upstream contract and sibling-client check

An additional primary-source check on 2026-12-06 retrieved the official Simple Machines `release-2.1` sources at revision `cfbe82a640ecac4991e71011b8d530c6380e346b` (committed 2026-12-05). This is upstream implementation evidence, not identification of Underc0de's deployed version or its modifications. A live form or returned native page is authoritative for the current site.

| Primary source | Consequence for this client |
| --- | --- |
| [SMF search permission and verification](https://github.com/SimpleMachines/SMF/blob/cfbe82a640ecac4991e71011b8d530c6380e346b/Sources/Search.php#L38-L69) | Search has a separate permission check and guest verification state. Successful board/topic reads must not be reported as proof of search access. The preflight and explicit verification error address a real upstream distinction. |
| [SMF search options](https://github.com/SimpleMachines/SMF/blob/cfbe82a640ecac4991e71011b8d530c6380e346b/Themes/default/Search.template.php#L57-L119) and [sort validation](https://github.com/SimpleMachines/SMF/blob/cfbe82a640ecac4991e71011b8d530c6380e346b/Sources/Search.php#L618-L638) | Match mode, author, title-only and age fields are real native concepts. Wire values are version-dependent: this revision accepts `id_msg` and `num_replies` and silently falls back to relevance for unknown sort names. Confirm actual Underc0de form options and search-field length before claiming those filters work; do not transplant another SMF version's spelling. |
| [SMF exact-message positioning](https://github.com/SimpleMachines/SMF/blob/cfbe82a640ecac4991e71011b8d530c6380e346b/Sources/Display.php#L247-L343) | Message IDs are resolved to the visible page using the server's actual page-size and visibility state. Exact-message reads should verify the requested ID after resolution, rather than guessing its page from an assumed messages-per-page value. |
| [SMF XML-feed selection and bounds](https://github.com/SimpleMachines/SMF/blob/cfbe82a640ecac4991e71011b8d530c6380e346b/Sources/News.php#L42-L79) and [upstream feed cache](https://github.com/SimpleMachines/SMF/blob/cfbe82a640ecac4991e71011b8d530c6380e346b/Sources/News.php#L230-L251) | A bounded recent feed is an appropriate discovery aid. An application-cache bypass does not prove an instantly current upstream feed: this upstream revision can cache feeds for 240 seconds. Neither that duration nor its maximum feed limit is asserted as Underc0de's configured value. |
| [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content) and [tool error handling](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#error-handling) | Return machine-readable structured data and serialized JSON text for client compatibility. Upstream access failures belong in actionable tool errors with `isError: true`, not successful empty results. An output schema is optional; no schema-validation guarantee is claimed where none is registered. |

The comparison also inspected the author's local `unknowcheats-mcp` and `reddit-mcp` READMEs. Their transferable ideas are persistent session ownership, exact source attribution, bounded continuation and explicit live-versus-archive coverage. Their board IDs, authentication backends, post schemas and archive assumptions are site-specific. In particular, Reddit OAuth, an optional local corpus and a vBulletin attachment-download workflow do not establish an Underc0de capability.

The existing tool set already covers the evidenced discovery-to-citation workflow. This additional check does not justify expanding the public surface with account changes, target testing or an unverified API integration.

### Live form confirmation and resulting refinements

On 2026-12-06 at 11:11 UTC, the attached browser returned the actual `action=search` form with HTTP 200. Its advanced `input[name=search]` explicitly had `maxlength=100`; its sort options were `relevance|desc`, `num_replies|desc`, `num_replies|asc`, `id_msg|desc` and `id_msg|asc`. Visible verification inputs remained present. These are observed Underc0de form values, independently consistent with the upstream source; they do not identify its precise SMF release or establish successful search execution.

The native-query schema and URL builder now enforce 3-100 characters and use `id_msg`/`num_replies`. Research plans omit invalid native templates for longer vocabulary variants while preserving the separate 2-200-character title-scan path. The `research_topic` prompt now starts with access and live board discovery and explains the verification-aware title fallback. Freshness wording distinguishes an MCP cache bypass from an upstream cache. End-to-end native result sorting remains unverified because guest verification stops query submission.
