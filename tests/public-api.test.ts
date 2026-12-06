import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadConfig, type Config } from '../src/config.js';
import { errorDetails, ForumError } from '../src/errors.js';
import { API_MAX_PREFIX, decodeApiText, PublicForumApi } from '../src/public-api.js';

const ROOT = 'https://api.underc0de.net/api/v1/forum/';
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
type Row = Record<string, unknown>;

function topic(overrides: Row = {}): Row {
  return { id_topic: 101, subject: b64('Autorización OAuth &amp; aislamiento <tenant>'), poster_name: 'Investigadora', id_member_started: 12, first_poster_time: 1_700_000_000, last_poster_time: 1_700_000_360, id_last_msg: 503, last_poster_name: 'Revisor', num_replies: 2, num_views: 4321, locked: 0, is_sticky: 1, ...overrides };
}
function post(overrides: Row = {}): Row {
  return { id_topic: 101, id_msg: 501, subject: b64('Análisis OAuth &amp; BOLA'), poster_name: 'Investigadora', id_member: 12, poster_time: 1_700_000_000, modified_time: 0, modified_name: '', likes: 3, body: b64('[b]fuente[/b]\r\n<em>HTML original</em> &amp; [code]alert("inert")[/code]'), ...overrides };
}
function envelope(rows: Row[] = [topic()]): Row { return { error: false, ecode: 200, emsg: rows }; }
function rawResponse(body: BodyInit | null, init: ResponseInit = {}, url = ROOT + 'list', redirected = false): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8');
  const response = new Response(body, { ...init, headers });
  Object.defineProperties(response, { url: { value: url }, redirected: { value: redirected } });
  return response;
}
function jsonResponse(data: unknown, init: ResponseInit = {}, url = ROOT + 'list'): Response { return rawResponse(JSON.stringify(data), init, url); }
type FetchHandler = (url: string, init: RequestInit) => Response | Promise<Response>;
function fixture(handler: FetchHandler = (url) => jsonResponse(envelope(url.endsWith('/replies') ? [post()] : [topic()]), {}, url), overrides: Partial<Config> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const config: Config = { ...loadConfig({}), requestIntervalMs: 0, timeoutMs: 500, ...overrides };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), options = init ?? {};
    calls.push({ url, init: options });
    return handler(url, options);
  }) as typeof fetch;
  return { api: new PublicForumApi(config, fetchImpl), calls, config };
}
const rejectsCode = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: unknown) => error instanceof ForumError && error.code === code);

test('base64 decoding preserves UTF-8 and MIME CR/LF wrapping with an exact byte cap', () => {
  const text = 'Árbol, inyección, żółć, 日本語 — línea\r\n'.repeat(8), encoded = b64(text);
  const wrapped = encoded.match(/.{1,76}/g)!.join('\r\n');
  assert.equal(decodeApiText(wrapped, Buffer.byteLength(text)), text);
  assert.equal(decodeApiText('', 0), '');
  assert.throws(() => decodeApiText(encoded, Buffer.byteLength(text) - 1), { code: 'API_INVALID_RESPONSE' });
});

test('base64 rejects noncanonical padding, whitespace, URL alphabet, malformed UTF-8 and nonstrings', () => {
  for (const value of ['Zg', 'Zg=', 'Zg===', 'Zh==', 'Zm9=', 'Z g==', 'Zg==\t', '_w==', '////=', 'Zg==junk', '/w==', 'wK8=', '\0', 123, null, {}]) {
    assert.throws(() => decodeApiText(value, 4096), { code: 'API_INVALID_RESPONSE' }, String(value));
  }
});

test('other successful HTTP statuses are never mislabeled as HTTP 200 source evidence', async () => {
  for (const status of [201, 202, 206]) {
    const f = fixture(() => jsonResponse(envelope(), { status }));
    await assert.rejects(f.api.listTopics({ prefixLimit: 1 }), (error: unknown) => error instanceof ForumError && error.code === 'API_UPSTREAM_ERROR' && error.details?.httpStatus === status);
    await f.api.close();
  }
});

test('only fixed anonymous read-only POST endpoints are used and parameters exclude private fields', async () => {
  const f = fixture((url, init) => {
    assert.ok([ROOT + 'list', ROOT + 'replies'].includes(url));
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('accept'), 'application/json');
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('x-api-key'), false);
    const parameters = JSON.parse(String(init.body));
    assert.deepEqual(Object.keys(parameters).sort(), url.endsWith('/list') ? ['board', 'limit'] : ['limit', 'topic']);
    return jsonResponse(envelope(url.endsWith('/list') ? [topic()] : [post()]), {}, url);
  });
  await f.api.listTopics({ board: 205, prefixLimit: 1 });
  await f.api.readTopic({ topic: 101, prefixLimit: 1 });
  assert.deepEqual(f.calls.map(call => JSON.parse(String(call.init.body))), [{ board: 205, limit: 1 }, { topic: 101, limit: 1 }]);
  await f.api.close();
});

test('topic IDs, entity-decoded titles, UTC dates and public permalinks are mapped without invented ordering', async () => {
  const f = fixture();
  const result = await f.api.listTopics({ board: 'https://underc0de.org/foro/index.php?board=205.0', prefixLimit: 1 });
  const item = result.topics[0]!;
  assert.equal(result.requestedBoardId, 205);
  assert.equal('boardId' in result, false);
  assert.equal('boardUrl' in result, false);
  assert.equal(result.coverage.boardFilterVerified, false);
  assert.equal(result.coverage.topicBoardIdsAvailable, false);
  assert.equal(item.id, 101);
  assert.equal(item.title, 'Autorización OAuth & aislamiento <tenant>');
  assert.equal(item.url, 'https://underc0de.org/foro/index.php?topic=101.0');
  assert.deepEqual(item.author, { name: 'Investigadora', memberId: 12 });
  assert.deepEqual(item.published, { unixSeconds: 1_700_000_000, iso: '2023-11-14T22:13:20.000Z', timeZone: 'UTC', sourceField: 'first_poster_time' });
  assert.equal(item.lastActivity?.sourceField, 'last_poster_time');
  assert.equal(item.lastMessageId, 503);
  assert.equal(item.pinned, true);
  assert.equal(item.locked, false);
  assert.equal(result.coverage.ordering, 'upstream_order_not_assumed_chronological');
  assert.equal(result.source.transport, 'official_api');
  assert.equal(result.source.httpStatus, 200);
  assert.ok(Number.isFinite(Date.parse(result.source.fetchedAt)));
  await f.api.close();
});

test('missing and zero dates remain unknown while valid upper date range stays UTC', async () => {
  const f = fixture(url => jsonResponse(envelope([topic({ first_poster_time: 0, last_poster_time: 253_402_300_799 })]), {}, url));
  const result = await f.api.listTopics({ board: 205 });
  assert.equal(result.topics[0]!.published, null);
  assert.equal(result.topics[0]!.lastActivity?.iso, '9999-12-31T23:59:59.000Z');
  await f.api.close();
});

test('prefix limits accept 1 and 100 and never claim native pagination or complete coverage', async () => {
  assert.equal(API_MAX_PREFIX, 100);
  const f = fixture(url => jsonResponse(envelope([]), {}, url));
  for (const limit of [1, 100]) {
    const result = await f.api.listTopics({ board: 205, prefixLimit: limit });
    assert.equal(result.coverage.requestedPrefixLimit, limit);
    assert.equal(result.coverage.returnedRows, 0);
    assert.equal(result.coverage.exhaustive, false);
    assert.equal(result.coverage.completeBoard, false);
    assert.equal(result.coverage.prefixOnly, true);
    assert.equal(result.coverage.upstreamPaginationSupported, false);
    assert.equal(result.coverage.upstreamTotal, null);
    assert.equal(result.coverage.nextOffset, null);
    assert.equal(result.coverage.nextPrefixLimit, limit === 100 ? null : 2);
  }
  await f.api.close();
});

test('invalid prefix limits fail before fetch for topic listings and message reads', async () => {
  const f = fixture();
  for (const prefixLimit of [0, -1, 101, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    await rejectsCode(f.api.listTopics({ board: 205, prefixLimit }), 'INVALID_ARGUMENT');
    await rejectsCode(f.api.readTopic({ topic: 101, prefixLimit }), 'INVALID_ARGUMENT');
    await rejectsCode(f.api.readPost({ topic: 101, prefixLimit }), 'INVALID_ARGUMENT');
  }
  assert.equal(f.calls.length, 0);
  await f.api.close();
});

test('known SEO boards use observed IDs but unknown SEO board and topic IDs are never guessed', async () => {
  const f = fixture();
  const known = await f.api.listTopics({ board: 'https://underc0de.org/foro/seguridad-en-servidores/' });
  assert.equal(known.requestedBoardId, 205);
  await rejectsCode(f.api.listTopics({ board: 'https://underc0de.org/foro/unknown-board/' }), 'API_NUMERIC_ID_REQUIRED');
  await rejectsCode(f.api.readTopic({ topic: 'https://underc0de.org/foro/hacking/123-numeric-title-prefix/' }), 'API_NUMERIC_ID_REQUIRED');
  assert.equal(f.calls.length, 1);
  await f.api.close();
});

test('native topic offsets are explicitly rejected rather than presented as API pagination', async () => {
  const f = fixture();
  await rejectsCode(f.api.readTopic({ topic: 'https://underc0de.org/foro/index.php?topic=101.20' }), 'API_PAGINATION_UNSUPPORTED');
  assert.equal(f.calls.length, 0);
  await f.api.close();
});

test('native board offsets are explicitly rejected rather than silently serving the beginning prefix', async () => {
  const f = fixture();
  await rejectsCode(f.api.listTopics({ board: 'https://underc0de.org/foro/index.php?board=205.40' }), 'API_PAGINATION_UNSUPPORTED');
  assert.equal(f.calls.length, 0);
  await f.api.close();
});

test('foreign URLs and state-changing forum actions cannot reach the fetch implementation', async () => {
  const f = fixture();
  for (const board of ['https://evil.test/foro/index.php?board=205.0', 'https://user:secret@underc0de.org/foro/index.php?board=205.0', 'https://underc0de.org/foro/index.php?action=logout', 'https://underc0de.org/foro/index.php?board=205.0;sid=secret']) {
    await rejectsCode(f.api.listTopics({ board }), 'INVALID_URL');
  }
  assert.equal(f.calls.length, 0);
  await f.api.close();
});

test('unsupported JSON envelopes and row containers fail without being accepted as empty data', async () => {
  for (const data of [null, [], 'text', {}, { error: false, ecode: '200', emsg: [] }, { error: false, ecode: 200, emsg: {} }, { error: false, ecode: 200, emsg: [null] }, { error: false, ecode: 200, emsg: [[]] }, { error: false, ecode: 200, emsg: ['row'] }, { error: 0, ecode: 200, emsg: [] }]) {
    const f = fixture(url => jsonResponse(data, {}, url));
    await rejectsCode(f.api.listTopics({ board: 205 }), 'API_INVALID_RESPONSE');
    await f.api.close();
  }
  const overflow = fixture(url => jsonResponse(envelope([topic(), topic({ id_topic: 102 })]), {}, url));
  await rejectsCode(overflow.api.listTopics({ board: 205, prefixLimit: 1 }), 'API_INVALID_RESPONSE');
  await overflow.api.close();
});

test('topic row schema rejects duplicate IDs, strings masquerading as numbers and unsupported flags', async () => {
  const invalid = [topic({ id_topic: 0 }), topic({ id_topic: '101' }), topic({ locked: 3 }), topic({ is_sticky: 2 }), topic({ poster_name: null }), topic({ num_views: Number.MAX_SAFE_INTEGER + 1 }), topic({ num_replies: -1 }), topic({ first_poster_time: '1700000000' }), topic({ subject: b64('x') + '\t' })];
  for (const row of invalid) {
    const f = fixture(url => jsonResponse(envelope([row]), {}, url));
    await rejectsCode(f.api.listTopics({ board: 205 }), 'API_INVALID_RESPONSE');
    await f.api.close();
  }
  const duplicate = fixture(url => jsonResponse(envelope([topic(), topic()]), {}, url));
  await rejectsCode(duplicate.api.listTopics({ board: 205 }), 'API_INVALID_RESPONSE');
  await duplicate.api.close();
});

test('message source markup is preserved verbatim, including mixed BBCode, HTML, entities and inert code', async () => {
  const markup = '[quote author=Ana]línea\r\n[/quote]<b>sin transformar</b>&amp;[code]<script>globalThis.executed=1</script>[/code]';
  const f = fixture(url => jsonResponse(envelope([post({ body: b64(markup) })]), {}, url));
  const result = await f.api.readTopic({ topic: 101 });
  const message = result.messages[0]!;
  assert.equal(message.body.format, 'mixed_smf_markup');
  assert.equal(message.body.sourceMarkup, markup);
  assert.equal(message.url, 'https://underc0de.org/foro/index.php?topic=101.msg501#msg501');
  assert.equal(message.modified, null);
  assert.equal(message.body.coverage.contentCharactersTotal, markup.length);
  assert.equal(message.body.coverage.externalUrlsFetched, false);
  assert.equal(message.body.coverage.codeExecuted, false);
  assert.equal(message.body.coverage.nextContentOffset, null);
  assert.equal(result.coverage.completeTopic, false);
  assert.equal(result.coverage.replyParentsKnown, false);
  assert.equal(result.coverage.aiLabelAvailable, false);
  assert.equal(f.calls.length, 1);
  await f.api.close();
});

test('exact message selection, explicit ID conflicts and absent-prefix errors are unambiguous', async () => {
  const f = fixture(url => jsonResponse(envelope([post(), post({ id_msg: 503, body: b64('exact message') })]), {}, url));
  const result = await f.api.readPost({ topic: 'https://underc0de.org/foro/index.php?topic=101.msg503#msg503' });
  assert.equal(result.selection, 'exact_message');
  assert.equal(result.message.id, 503);
  assert.equal(result.message.body.sourceMarkup, 'exact message');
  assert.deepEqual(JSON.parse(String(f.calls[0]!.init.body)), { topic: 101, limit: 100 });
  await rejectsCode(f.api.readPost({ topic: 'https://underc0de.org/foro/index.php?topic=101.msg503', messageId: 501 }), 'INVALID_ARGUMENT');
  assert.equal(f.calls.length, 1);
  await rejectsCode(f.api.readPost({ topic: 101, messageId: 999 }), 'MESSAGE_NOT_IN_API_WINDOW');
  await rejectsCode(f.api.readTopic({ topic: 'https://underc0de.org/foro/index.php?topic=101.msg999' }), 'MESSAGE_NOT_IN_API_WINDOW');
  await f.api.close();
});

test('source windows reconstruct original markup exactly and reject offsets beyond its length', async () => {
  const markup = '[code]\r\n' + 'á<raw>&amp;[b]texto[/b]\n'.repeat(12) + '[/code]';
  const f = fixture(url => jsonResponse(envelope([post({ body: b64(markup) })]), {}, url));
  let rebuilt = '', contentOffset = 0;
  for (;;) {
    const result = await f.api.readPost({ topic: 101, messageId: 501, contentOffset, maxContentChars: 100, fresh: false });
    const body = result.message.body;
    assert.equal(body.coverage.contentOffset, contentOffset);
    assert.equal(body.coverage.contentCharactersTotal, markup.length);
    assert.equal(body.coverage.returnedContentCharacters, body.sourceMarkup.length);
    rebuilt += body.sourceMarkup;
    if (body.coverage.nextContentOffset === null) break;
    assert.ok(body.coverage.nextContentOffset > contentOffset);
    contentOffset = body.coverage.nextContentOffset;
  }
  assert.equal(rebuilt, markup);
  assert.equal(f.calls.length, 1);
  const end = await f.api.readPost({ topic: 101, contentOffset: markup.length, fresh: false });
  assert.equal(end.message.body.sourceMarkup, '');
  assert.equal(end.message.body.coverage.nextContentOffset, null);
  await rejectsCode(f.api.readPost({ topic: 101, contentOffset: markup.length + 1, fresh: false }), 'INVALID_ARGUMENT');
  await rejectsCode(f.api.readPost({ topic: 101, maxContentChars: 99 }), 'INVALID_ARGUMENT');
  await rejectsCode(f.api.readPost({ topic: 101, contentOffset: -1 }), 'INVALID_ARGUMENT');
  await f.api.close();
});

test('source markup windows preserve Unicode scalar boundaries', async () => {
  const markup = 'x'.repeat(99) + '🔐' + 'y'.repeat(120);
  const f = fixture(url => jsonResponse(envelope([post({ body: b64(markup) })]), {}, url));
  const first = await f.api.readPost({ topic: 101, maxContentChars: 100, fresh: false });
  assert.equal(first.message.body.sourceMarkup, 'x'.repeat(99));
  assert.equal(first.message.body.coverage.nextContentOffset, 99);
  const second = await f.api.readPost({ topic: 101, contentOffset: 99, maxContentChars: 100, fresh: false });
  assert.equal(first.message.body.sourceMarkup + second.message.body.sourceMarkup, markup.slice(0, second.message.body.coverage.nextContentOffset!));
  assert.doesNotMatch(first.message.body.sourceMarkup, /[\uD800-\uDFFF]/u);
  await rejectsCode(f.api.readPost({ topic: 101, contentOffset: 100, maxContentChars: 100, fresh: false }), 'INVALID_ARGUMENT');
  await f.api.close();
});

test('topic content uses a bounded aggregate budget and exposes recovery offsets for every truncated message', async () => {
  const markup = 'x'.repeat(40_000);
  const f = fixture(url => jsonResponse(envelope([post({ body: b64(markup) }), post({ id_msg: 502, body: b64(markup) }), post({ id_msg: 503, body: b64('tail') })]), {}, url));
  const result = await f.api.readTopic({ topic: 101, maxContentChars: 50_000 });
  assert.equal(result.messages.reduce((total, message) => total + message.body.sourceMarkup.length, 0), 60_000);
  assert.equal(result.messages[1]!.body.coverage.nextContentOffset, 20_000);
  assert.equal(result.messages[2]!.body.coverage.nextContentOffset, 0);
  assert.equal(result.coverage.contentTruncated, true);
  assert.match(result.coverage.contentRecovery, /contentOffset/);
  await f.api.close();
});

test('empty or cross-topic messages and duplicate message IDs are rejected as incomplete evidence', async () => {
  const empty = fixture(url => jsonResponse(envelope([]), {}, url));
  await rejectsCode(empty.api.readTopic({ topic: 101 }), 'API_TOPIC_EMPTY_OR_INACCESSIBLE');
  await rejectsCode(empty.api.readPost({ topic: 101, messageId: 501 }), 'MESSAGE_NOT_IN_API_WINDOW');
  await empty.api.close();
  for (const rows of [[post({ id_topic: 102 })], [post(), post()], [post({ poster_time: 'yesterday' })], [post({ body: '/w==' })]]) {
    const f = fixture(url => jsonResponse(envelope(rows), {}, url));
    await rejectsCode(f.api.readTopic({ topic: 101 }), 'API_INVALID_RESPONSE');
    await f.api.close();
  }
});

test('title search folds accents, implements all/any terms and admits its nonexhaustive title-only scope', async () => {
  const rows = [topic({ id_topic: 101, subject: b64('Autorización OAuth entre tenants') }), topic({ id_topic: 102, subject: b64('OAuth y sesiones') }), topic({ id_topic: 103, subject: b64('SSRF en API') })];
  const f = fixture(url => jsonResponse(envelope(rows), {}, url));
  const all = await f.api.searchTitles({ board: 205, query: 'autorizacion OAUTH', match: 'all' });
  assert.deepEqual(all.results.map(result => result.id), [101]);
  assert.deepEqual(all.results[0]!.matchedTerms, ['autorizacion', 'oauth']);
  const any = await f.api.searchTitles({ board: 205, query: 'autorización SSRF', match: 'any' });
  assert.deepEqual(any.results.map(result => result.id), [101, 103]);
  assert.equal(any.method, 'bounded_api_prefix_title_scan');
  assert.equal(any.coverage.exhaustive, false);
  assert.equal(any.coverage.titleOnly, true);
  assert.equal(any.coverage.nativeFullTextSearch, false);
  assert.equal(any.coverage.upstreamPaginationSupported, false);
  assert.equal(any.coverage.topicsScanned, 3);
  assert.equal(any.coverage.distinctTopicsScanned, 3);
  assert.equal(any.coverage.boardFilterVerified, false);
  assert.equal(any.requestedBoardId, 205);
  assert.equal('boardId' in any.results[0]!, false);
  assert.equal(any.source.transport, 'official_api');
  assert.equal(f.calls.length, 1);
  const absent = await f.api.searchTitles({ board: 205, query: 'request smuggling' });
  assert.equal(absent.results.length, 0);
  assert.match(absent.coverage.note, /Zero matches says nothing/);
  await f.api.close();
});

test('search reads a single unverified upstream prefix and accounts for omitted matches without board membership', async () => {
  const rows = Array.from({ length: 5 }, (_, index) => topic({ id_topic: 101 + index, subject: b64('OAuth tenant ' + index) }));
  const f = fixture(url => jsonResponse(envelope(rows), {}, url));
  const result = await f.api.searchTitles({ board: 13, query: 'OAuth', prefixLimit: 5, maxResults: 2 });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(JSON.parse(String(f.calls[0]!.init.body)), { board: 13, limit: 5 });
  assert.equal(result.requestedBoardId, 13);
  assert.equal(result.coverage.topicsScanned, 5);
  assert.equal(result.coverage.distinctTopicsScanned, 5);
  assert.equal(result.coverage.matchingTopicsOmitted, 3);
  assert.equal(result.coverage.boardFilterVerified, false);
  assert.equal(result.coverage.exhaustive, false);
  assert.equal(result.coverage.titleOnly, true);
  assert.equal('boards' in result.coverage, false);
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every(item => !('boardId' in item) && !('boardUrl' in item)));
  assert.equal(result.source.url, ROOT + 'list');
  for (const query of ['', 'x', 'x'.repeat(201), 'OAuth\nsecret', Array.from({ length: 17 }, (_, i) => `x${i}`).join(' ')]) await rejectsCode(f.api.searchTitles({ board: 205, query }), 'INVALID_ARGUMENT');
  await f.api.close();
});

test('identical five-topic responses for unrelated board selectors never establish board membership', async () => {
  const rows = Array.from({ length: 5 }, (_, index) => topic({ id_topic: 101 + index, subject: b64('Tema público ' + index) }));
  const f = fixture(url => jsonResponse(envelope(rows), {}, url));
  const observed: Awaited<ReturnType<PublicForumApi['listTopics']>>[] = [];
  for (const board of [205, 13, 81, 2_147_483_647]) {
    const result = await f.api.listTopics({ board, prefixLimit: 5 });
    observed.push(result);
    assert.equal(result.requestedBoardId, board);
    assert.equal(result.source.parameters.board, board);
    assert.equal(result.coverage.boardFilterVerified, false);
    assert.equal(result.coverage.topicBoardIdsAvailable, false);
    assert.equal(result.coverage.scope, 'upstream_window_unverified_board_filter');
    assert.equal(result.coverage.exhaustive, false);
    assert.equal('boardId' in result, false);
    assert.equal('boardUrl' in result, false);
    assert.ok(result.topics.every(item => !('boardId' in item) && !('boardUrl' in item)));
  }
  for (const result of observed.slice(1)) assert.deepEqual(result.topics, observed[0]!.topics);
  assert.equal(f.calls.length, 4);
  const defaultSelector = await f.api.listTopics();
  assert.equal(defaultSelector.requestedBoardId, 205);
  assert.equal(defaultSelector.coverage.boardFilterVerified, false);
  await f.api.close();
});

test('cached reads retain their original source time, fresh reads refetch and TTL expiry is honored', async () => {
  const f = fixture(undefined, { cacheTtlMs: 25 });
  const first = await f.api.listTopics({ board: 205 });
  const cached = await f.api.listTopics({ board: 205 });
  assert.equal(cached.source.cacheHit, true);
  assert.equal(cached.source.fetchedAt, first.source.fetchedAt);
  assert.equal(f.calls.length, 1);
  const fresh = await f.api.listTopics({ board: 205, fresh: true });
  assert.equal(fresh.source.cacheHit, false);
  assert.equal(f.calls.length, 2);
  await delay(40);
  const expired = await f.api.listTopics({ board: 205 });
  assert.equal(expired.source.cacheHit, false);
  assert.equal(f.calls.length, 3);
  await f.api.close();
});

test('different prefix budgets have separate cache entries and zero cache storage disables reuse', async () => {
  const f = fixture(undefined, { cacheTtlMs: 30_000 });
  await f.api.listTopics({ board: 205, prefixLimit: 1 });
  await f.api.listTopics({ board: 205, prefixLimit: 2 });
  await f.api.listTopics({ board: 205, prefixLimit: 1 });
  assert.equal(f.calls.length, 2);
  await f.api.close();
  for (const overrides of [{ cacheTtlMs: 0 }, { maxCacheEntries: 0 }]) {
    const uncached = fixture(undefined, overrides);
    await uncached.api.listTopics({ board: 205 });
    await uncached.api.listTopics({ board: 205 });
    assert.equal(uncached.calls.length, 2);
    await uncached.api.close();
  }
});

test('identical pending requests coalesce and independent requests stay serialized', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let active = 0, maxActive = 0;
  const f = fixture(async url => { active++; maxActive = Math.max(maxActive, active); await gate; active--; return jsonResponse(envelope([topic()]), {}, url); });
  const first = f.api.listTopics({ board: 205 }), duplicate = f.api.listTopics({ board: 205 }), other = f.api.listTopics({ board: 13 });
  await delay(5);
  assert.equal(f.calls.length, 1);
  release();
  await Promise.all([first, duplicate, other]);
  assert.equal(f.calls.length, 2);
  assert.equal(maxActive, 1);
  await f.api.close();
});

test('429 and Retry-After 503 establish a cross-endpoint cooldown without automatic retries', async () => {
  for (const status of [429, 503]) {
    const f = fixture(url => jsonResponse({ error: true, emsg: 'private server text' }, { status, headers: { 'retry-after': '60' } }, url));
    await rejectsCode(f.api.listTopics({ board: 205 }), 'RATE_LIMITED');
    await rejectsCode(f.api.readPost({ topic: 101 }), 'RATE_LIMITED');
    assert.equal(f.calls.length, 1);
    await f.api.close();
  }
});

test('timeouts bound fetch implementations that ignore abort and a later valid request can proceed', async () => {
  let signal: AbortSignal | undefined;
  const f = fixture((url, init) => {
    if (f.calls.length === 1) { signal = init.signal ?? undefined; return new Promise<Response>(() => {}); }
    return jsonResponse(envelope([topic()]), {}, url);
  }, { timeoutMs: 25 });
  const started = Date.now();
  await rejectsCode(f.api.listTopics({ board: 205 }), 'TIMEOUT');
  assert.ok(Date.now() - started < 1000);
  assert.equal(signal?.aborted, true);
  assert.equal((await f.api.listTopics({ board: 13 })).topics.length, 1);
  await f.api.close();
});

test('timeouts cancel a response body that never finishes', async () => {
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); }, cancel() { cancelled++; } });
  const f = fixture(url => rawResponse(stream, {}, url), { timeoutMs: 25 });
  await rejectsCode(f.api.listTopics({ board: 205 }), 'TIMEOUT');
  assert.equal(cancelled, 1);
  await f.api.close();
});

test('late responses after a timed-out fetch cannot install stale cooldown state', async () => {
  let completeLate!: (response: Response) => void;
  const late = new Promise<Response>(resolve => { completeLate = resolve; });
  const f = fixture(url => f.calls.length === 1 ? late : jsonResponse(envelope([topic()]), {}, url), { timeoutMs: 25 });
  await rejectsCode(f.api.listTopics({ board: 205 }), 'TIMEOUT');
  completeLate(jsonResponse({ error: true }, { status: 429, headers: { 'retry-after': '60' } }));
  await delay(0);
  assert.equal((await f.api.listTopics({ board: 13 })).topics.length, 1);
  await f.api.close();
});

test('declared and streamed response-byte limits are enforced and oversized streams are cancelled', async () => {
  const declared = fixture(url => rawResponse('{}', { headers: { 'content-length': '1000' } }, url), { maxResponseBytes: 64 });
  await rejectsCode(declared.api.listTopics({ board: 205 }), 'RESPONSE_TOO_LARGE');
  await declared.api.close();
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(40)); controller.enqueue(new Uint8Array(40)); }, cancel() { cancelled++; } });
  const streamed = fixture(url => rawResponse(stream, {}, url), { maxResponseBytes: 64 });
  await rejectsCode(streamed.api.listTopics({ board: 205 }), 'RESPONSE_TOO_LARGE');
  assert.equal(cancelled, 1);
  await streamed.api.close();
});

test('wrong content types, invalid JSON and invalid JSON UTF-8 cannot become forum data', async () => {
  const responses = [rawResponse('<html>Verify you are human</html>', { headers: { 'content-type': 'text/html' } }), rawResponse('not json'), rawResponse(Uint8Array.of(0xff)), rawResponse(null, { status: 204 })];
  for (const response of responses) {
    const f = fixture(() => response);
    await rejectsCode(f.api.listTopics({ board: 205 }), response.status === 204 ? 'API_UPSTREAM_ERROR' : 'API_INVALID_RESPONSE');
    await f.api.close();
  }
});

test('redirect markers and any changed endpoint are rejected before returning content', async () => {
  for (const response of [rawResponse(JSON.stringify(envelope()), {}, ROOT + 'list', true), jsonResponse(envelope(), {}, 'https://evil.test/private'), jsonResponse(envelope(), {}, ROOT + 'login'), jsonResponse(envelope(), {}, ROOT + 'list?token=secret')]) {
    const f = fixture(() => response);
    await rejectsCode(f.api.listTopics({ board: 205 }), 'API_UNSAFE_REDIRECT');
    await f.api.close();
  }
});

test('challenge, access denial and HTTP upstream failures remain distinct sanitized errors', async () => {
  for (const [status, code, headers] of [[403, 'API_CHALLENGE_REQUIRED', { 'cf-mitigated': 'challenge' }], [401, 'API_ACCESS_DENIED', {}], [403, 'API_ACCESS_DENIED', {}], [500, 'API_UPSTREAM_ERROR', {}]] as const) {
    const f = fixture(url => rawResponse('token=DO_NOT_EXPOSE cookie=PRIVATE', { status, headers }, url));
    await assert.rejects(f.api.listTopics({ board: 205 }), error => {
      assert.ok(error instanceof ForumError);
      assert.equal(error.code, code);
      assert.doesNotMatch(JSON.stringify(errorDetails(error)), /DO_NOT_EXPOSE|PRIVATE/);
      return true;
    });
    await f.api.close();
  }
});

test('upstream JSON error bodies and network exceptions never leak tokens, cookies or server diagnostics', async () => {
  for (const handler of [(url: string) => jsonResponse({ error: true, ecode: 401, emsg: 'Bearer SECRET_TOKEN', token: 'SECRET_TOKEN', session: 'COOKIE_VALUE' }, {}, url), () => { throw new Error('https://user:SECRET_TOKEN@host/private Cookie: COOKIE_VALUE'); }]) {
    const f = fixture(handler);
    await assert.rejects(f.api.listTopics({ board: 205 }), error => {
      assert.ok(error instanceof ForumError);
      assert.ok(['API_UPSTREAM_ERROR', 'API_NETWORK_ERROR'].includes(error.code));
      assert.doesNotMatch(JSON.stringify(errorDetails(error)), /SECRET_TOKEN|COOKIE_VALUE|user:|host\/private/);
      return true;
    });
    await f.api.close();
  }
  const extra = fixture(url => jsonResponse({ ...envelope([topic({ token: 'SECRET_TOKEN' })]), token: 'SECRET_TOKEN' }, { headers: { 'set-cookie': 'COOKIE_VALUE' } }, url));
  assert.doesNotMatch(JSON.stringify(await extra.api.listTopics({ board: 205 })), /SECRET_TOKEN|COOKIE_VALUE/);
  await extra.api.close();
});

test('catalog is explicitly local and status verifies only a nonempty live sample', async () => {
  const f = fixture();
  const catalog = f.api.catalog();
  assert.equal(catalog.source.live, false);
  assert.equal(catalog.coverage.liveDirectoryVerified, false);
  assert.equal(catalog.coverage.exhaustive, false);
  assert.equal(f.calls.length, 0);
  catalog.boards[0]!.name = 'client mutation';
  assert.notEqual(f.api.catalog().boards[0]!.name, 'client mutation');
  const status = await f.api.status();
  assert.equal(status.accessVerified, true);
  assert.equal(status.browserRequired, false);
  assert.equal(status.verificationScope, 'topic_data_only_unverified_board_scope');
  assert.equal(status.requestedBoardId, 205);
  assert.equal('sampleBoardId' in status, false);
  assert.equal(status.coverage.liveDirectoryVerified, false);
  assert.equal(status.coverage.nativePaginationSupported, false);
  await f.api.close();
  const empty = fixture(url => jsonResponse(envelope([]), {}, url));
  await rejectsCode(empty.api.status(), 'API_SAMPLE_EMPTY');
  await empty.api.close();
});

test('the API operates with unusable browser paths and never creates or touches a browser profile', async () => {
  const unused = path.join(tmpdir(), 'underc0de-api-no-browser-' + randomUUID());
  assert.equal(existsSync(unused), false);
  const f = fixture(undefined, { dataDir: unused, chromePath: path.join(unused, 'missing-browser.exe'), camoufoxExecutable: path.join(unused, 'missing-camoufox.exe'), cdpEndpoint: 'http://127.0.0.1:1', transport: 'browser' });
  await f.api.listTopics({ board: 205 });
  await f.api.readPost({ topic: 101 });
  await f.api.status();
  await f.api.close();
  assert.equal(existsSync(unused), false);
  assert.ok(f.calls.every(call => call.url.startsWith(ROOT)));
  await rejectsCode(f.api.listTopics({ board: 205 }), 'TRANSPORT_CLOSED');
});
