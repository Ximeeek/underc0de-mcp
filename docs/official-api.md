# Official public forum API

Observation date: **2026-12-06**. This document records independently checked behavior of the Underc0de project's public dashboard service. It is not an availability guarantee or a statement issued by the forum operator.

## Working access path

The fixed service at `https://api.underc0de.net/api/v1/forum/` returned real topic metadata and message bodies through anonymous, read-only requests. No browser, forum account, API key or transferred session was needed for these observed reads. This is a separate published service interface, not a method for completing or bypassing browser verification.

The two supported upstream operations use POST to submit read parameters:

| Endpoint | Required JSON body | Successful response |
| --- | --- | --- |
| `https://api.underc0de.net/api/v1/forum/list` | `{ "board": 205, "limit": 3 }` | Topic rows in `emsg`; board filtering is not verified |
| `https://api.underc0de.net/api/v1/forum/replies` | `{ "topic": 56269, "limit": 3 }` | Message rows in `emsg`, including the first message in the observed discussion |

The MCP submits numeric values for `board` and `topic`. Topic/message IDs in returned rows identify actual public resources. The accepted `board` request field does **not** prove that its value filters those rows; the later comparison below found identical results even for a nonexistent board ID. `id_board` is not an accepted substitute for `board` in the measured request. Examples above are not permanent fixtures or a promise that those resources remain accessible.

Earlier probes submitted only `{}` or a `limit`, and received an upstream HTTP 400 wrapped by the dashboard service as HTTP 502. Those probes did not establish a working content API. The later request with the required `board` field returned real rows. A successful `/health` response alone remains insufficient evidence of forum access.

The MCP deliberately calls only these two exact HTTPS endpoints. It does not accept an arbitrary API origin, forward credentials, invoke account actions, follow redirects, automatically retry failures or switch to a browser after an API failure. Browser verification and the existing HTML transport remain separate operations.

## MCP tools and CLI

The server exposes **20 tools**: the existing 14 native-HTML/session/research tools and these six explicit API tools. The API tools do not silently replace the contracts of `list_boards`, `list_topics`, `read_topic`, `read_post` or native search.

| API tool | Contract |
| --- | --- |
| `public_api_status` | Verify that the API returns actual topic data. The request uses a sample `board` value; the result does not verify membership in that board, a live directory or native full-text search. |
| `api_board_catalog` | Return nine curated native research-board IDs observed previously, with `live: false` and a snapshot date. This is an offline catalogue, not API directory discovery or evidence that the API applies those filters. |
| `list_api_topics` | Read the first `prefixLimit` returned topic rows. Preserve the requested board ID as a request parameter, not verified row membership; preserve authors, first-publication metadata and separate last-activity metadata. |
| `read_api_topic` | Read the bounded beginning of a topic with exact message IDs, public permalinks, author metadata and recoverable source-markup windows. |
| `read_api_post` | Select and verify a message ID within the fetched prefix; recover its source markup with `contentOffset`. Without a target message ID, selection is explicitly the first message in the API prefix. |
| `search_api_titles` | Match titles in one bounded API prefix whose board scope is unverified. This is a client-side title scan, not native search, message-body search or several independent board windows. |

After building, run:

```sh
node dist/cli.js check-api
```

`check-api` checks the public API content path. The original `check` command still checks the HTML forum path; a browser challenge there does not automatically establish an API failure, and API success does not establish HTML access.

## Board filtering must not be assumed

At **12:21:49-12:21:56 UTC on 2026-12-06**, four additional paced requests submitted `limit: 5` with `board` values **205, 13, 81 and 2147483647**. Every request returned HTTP 200 and exactly the same five complete rows, not merely the same first or pinned topic. The returned IDs were `[56269, 56430, 56335, 55383, 55788]`. The SHA-256 digest of `JSON.stringify(emsg)` was identical for all four responses:

```text
b3c8f84387cc82f8ca5ab6c3a33543852199a4cf8dd83f284f3ee1b0b551024a
```

The rows contained no board/category field that could independently verify membership. Even the nonexistent-board control returned this same sample. The supported conclusion is therefore **unknown board scope**, not four successful board filters or a verified global forum feed. Retain `requestedBoardId` separately and report `boardFilterVerified: false`. Do not label returned topics or title matches as belonging to the requested board.

The public proxy accepts a generic JSON record and supplies no typed `board` convention. Inspection of the Underc0de dashboard-admin source at revision `f8090ee07b8a8c3688276e82fdf752d666a72017` and a scoped code search of the official project's public repositories found no frontend list/replies caller establishing an array, string or legacy JSON alternative. The PHP fragment cited below is an integration example, not the deployed PHP implementation. No alternate input shape is inferred from it.

Repeated requests with different unverified `board` values must not multiply title-search coverage. The title scan operates on one API prefix, deduplicates returned topics and keeps its source scope unknown. The curated native board catalogue remains useful as dated HTML-navigation context, but cannot repair missing API membership evidence.

## Bounded prefixes, not native pagination

`prefixLimit` is an integer from **1 to 100**. The MCP maps it to upstream `limit`. The measured service respected `limit`, but ignored `start`, `offset` and `page` parameters: those variations returned the same initial topic or message IDs. The response has no native total or continuation metadata.

API coverage therefore reports `prefixOnly: true`, `upstreamPaginationSupported: false`, `upstreamTotal: null`, `nextOffset: null` and `exhaustive: false`. Board and topic completeness remain false even when fewer rows arrive than requested. A short response is not proof that a board or discussion is complete.

`nextPrefixLimit`, when present, proposes a larger bounded beginning window, not a next page. A larger prefix overlaps the smaller prefix. It must not be counted as independent coverage of additional pages. The implementation preserves upstream order without declaring that the returned prefix is chronologically sorted or scoped to a verified board.

Exact-message selection is also bounded. `read_api_post` searches the returned prefix and checks the requested message ID. `MESSAGE_NOT_IN_API_WINDOW` means that the message was not in that fetched window; it does not prove deletion, lack of permission or absence from the topic. Increase `prefixLimit` within the cap or explicitly use the HTML `read_post` tool when that transport has access. Native topic offsets are not emulated by pretending the API supports them.

For title scans, the query is 2-200 characters with at most 16 terms. Matching is case/accent-insensitive, with `all` or `any` term matching. `search_api_titles` scans one API prefix bounded to 100 rows and returns at most 100 results. Its coverage distinguishes scanned titles, matches in that window and matches omitted by the result limit. Zero matches says nothing about message bodies, older topics or any particular board.

## Envelope, encoding and attribution

A successful measured envelope contains `error: false`, numeric `ecode: 200` and an `emsg` array. The measured envelopes also contained `jwt` and `expiresAt` fields; these are not research data and are discarded. An error envelope or unsupported response is not converted into a successful empty result.

The relevant upstream row fields are:

| Rows | Fields and meaning |
| --- | --- |
| Topics | `id_topic`, `subject`, `poster_name`, `id_member_started`, `first_poster_time`, `last_poster_time`, `id_last_msg`, `last_poster_name`, `num_replies`, `num_views`, `locked`, `is_sticky` |
| Messages | `id_topic`, `id_msg`, `id_member`, `poster_name`, `subject`, `body`, `poster_time`, `modified_time`, `modified_name`, `likes` |

IDs, counts, flags and Unix times were JSON numbers. Names and encoded text were strings. Some rows also provided ISO time strings. The MCP validates the required fields rather than treating arbitrary JSON objects as accepted evidence.

`subject` is base64-encoded UTF-8. `body` uses MIME-style base64 with line wrapping; the three inspected bodies contained LF characters. The decoder accepts CR/LF wrapping, validates canonical base64 after removing those line breaks, enforces decoded-size bounds and decodes UTF-8 strictly. It does not guess a different encoding after malformed input.

Decoded message bodies contain **mixed SMF source markup**: BBCode and HTML fragments such as line breaks can coexist. The API result labels this `mixed_smf_markup` and returns the original decoded stream as `sourceMarkup`. It is not a synthesized HTML document or a normalized rendering. Markup, links and code remain inert source material. External links are not fetched and code is not executed.

`read_api_post` exposes `contentOffset`, `contentCharactersTotal`, `returnedContentCharacters`, `nextContentOffset` and truncation coverage. Follow the returned continuation offset for the same exact message. These offsets address UTF-16 code units in the original decoded JavaScript string, not bytes in the base64 representation or native forum page offsets. An offset inside a surrogate pair is rejected, and a window ending at a pair boundary is shortened rather than returning half a character. Topic-level content budgets are separate from which message rows were fetched.

Provenance preserves the exact API endpoint, read method, submitted numeric parameters, fetch time, cache status and `transport: official_api`. Public citations point to native forum permalinks:

```text
https://underc0de.org/foro/index.php?topic=TOPIC_ID.0
https://underc0de.org/foro/index.php?topic=TOPIC_ID.msgMESSAGE_ID#msgMESSAGE_ID
```

These links identify the original discussion and message. They do not assert that a separate browser will be admitted without verification. The API endpoint and its POST parameters remain the actual retrieval source.

### Dates and source labels

`first_poster_time` describes the topic's first publication; `last_poster_time` describes later activity. They must not be collapsed into a single publication date. Message `poster_time` describes that message; a nonzero `modified_time` is separate edit metadata. Zero or missing modification time is not converted into a publication event. The MCP preserves the source field and Unix seconds and derives UTC ISO timestamps from those seconds, rather than interpreting a localized forum display string.

The observed `replies` response included the first message: its `poster_time` matched the list row's `first_poster_time`. That observation does not establish a complete reply tree. Reply-parent relationships remain unknown.

The measured API rows did not expose the native DOM's explicit AI-generation marker. An author name alone is not that marker. API coverage therefore reports that the AI label is unavailable; absence of a label must not become a claim of human authorship or a fabricated `labeled_ai` classification. The existing HTML tools retain their separate source-marker behavior.

## Reproducible research observations

The focused content-contract investigation made **11 forum API requests between 12:08 and 12:11 UTC on 2026-12-06**. Ten returned accepted content envelopes; one deliberate control omitted the required `board` field by substituting `id_board` and returned an upstream error. Separate portal and health reachability checks are not included in that denominator.

| Request group | Calls | Observation |
| --- | ---: | --- |
| Topic lists requesting `board` values 205 and 13 | 2 | HTTP 200 with three and two rows respectively; board membership not established |
| Board-13 lists with `start`, `offset` or `page` | 3 | HTTP 200, repeating the same initial two topic IDs |
| One returned topic with reply limits 1, 2 and 3 | 3 | HTTP 200 with the requested number of messages; limit 3 matched the observed two replies plus first post |
| The same topic with reply `start` or `offset` | 2 | HTTP 200, repeating the first two message IDs |
| Unsupported `id_board` control, without `board` | 1 | HTTP 502 reporting upstream HTTP 400; no accepted topic data |

These initial 11 requests establish content-envelope and encoding observations, not verified board filtering. The four later board comparisons above bring this focused investigation to **15 forum API requests** and invalidate the earlier assumption that changing the scalar `board` value selected a different board. Their HTTP 200 responses do not count as successful filter tests.

These are contract observations, not independent availability trials, a stress test or proof of 99% reliability. Changing ignored or unverified parameters and re-reading an overlapping prefix do not establish broad corpus coverage. The supplied catalogue and this report do not make any promise about future admission, quotas or site policy.

## Advanced research workflow

For a fictional multi-tenant SaaS investigation involving SSRF, OAuth/OIDC and object-level authorization, use the tools to collect attributable context. This is a query plan, not a scan or an instruction to attack a company.

1. Call `public_api_status` with `fresh: true`, then `api_board_catalog`. Treat the catalogue as dated native-navigation context. An API list read does not verify membership in a selected catalogue board.
2. Use `search_api_titles` on one bounded API prefix, for example `prefixLimit: 30` and `maxResults: 20`. Run separate focused query variants such as `SSRF`, `OAuth OIDC`, `IDOR BOLA` or Spanish `control acceso`, only where useful. With `match: any`, terms within a query are alternatives; they do not express a full-text Boolean search. Reusing the same prefix for another query changes the vocabulary, not the researched corpus size.
3. For each plausible returned topic, call `read_api_topic` using its returned ID and an explicit bounded prefix. Inspect original dates, component/version assumptions, identity state, tenant boundary and replies that correct the first claim. Distinguish a title match from technical relevance.
4. Select an exact returned message with `read_api_post`. Follow `nextContentOffset` until the relevant source stream is recovered. Preserve the message permalink and API provenance with the claim; do not quote a truncated window as the entire discussion.
5. Compare preconditions across independent discussions: server-side request origin for SSRF, issuer/client/session assumptions for OAuth/OIDC, and actor/object/tenant ownership for IDOR/BOLA. A copied writeup, later reply or possible generated answer is not independent corroboration. Check technical claims against maintained primary documentation.
6. Record the unknown API board scope, the bounded title prefix, unavailable native full-text search and any exact message outside the 100-row cap. Do not present requested board IDs as searched boards. When verified board discovery, native pagination or guest search is needed, use the explicit HTML tools only after their own access check succeeds.

The MCP researches public source material. It does not test the fictional target, execute a forum snippet, resolve verification prompts or infer a confirmed vulnerability from search terms.

## Primary implementation sources

The relevant public service revision was unchanged during this investigation: **`a192309e40278e8e973474eb3589f4288691f2eb`**. Source code identifies the integration and request forwarding; the live responses above establish the observed anonymous data contract.

- [Service configuration](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/configs.ts) defaults the backing forum API to the forum's `extern/api.php`.
- [Forum routes](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/modules/forum/infrastructure/routes/ForumRoutes.ts) declare the list and replies proxy operations. They do not document API directory discovery or native search.
- [Proxy controllers](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/modules/forum/infrastructure/controllers/ForumProxyControllers.ts) forward submitted JSON and wrap transport failures as HTTP 502.
- [Forum API proxy](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/helpers/forumApiProxy.ts) selects the fixed list/replies actions and processes returned envelopes.
- [Timestamp enrichment](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/src/helpers/forumTimestampEnricher.ts) explains additional time metadata; field meanings must still be distinguished.
- [Official PHP integration fragment](https://github.com/underc0delabs/underc0de-dashboard-service/blob/a192309e40278e8e973474eb3589f4288691f2eb/scripts/forum-api-poster-time.snippet.php) discusses topic/message timestamps and the board/limit selection variables.

Historical browser and unsuccessful API observations remain in [access-research.md](access-research.md) and [feature-research.md](feature-research.md). They are retained with their original scope; this later working contract supersedes the earlier conclusion that no usable API content response had yet been obtained.
