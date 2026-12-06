import assert from 'node:assert/strict';
import test from 'node:test';
import { ForumClient } from '../src/forum.js';
import { requireNativeSearchAccess } from '../src/search-capabilities.js';
import { errorDetails } from '../src/errors.js';

const base = 'https://underc0de.org/foro/';
const form = (inputs = '') => '<form action="' + base + 'index.php?action=search2" method="post"><input name="search">' + inputs + '</form>';
const source = { url: base + 'synthetic-board/', fetchedAt: '2026-12-06T12:00:00.000Z', cacheHit: false, encoding: 'utf-8', transport: 'browser_fetch', httpStatus: 200, httpStatusSource: 'browser_fetch_response' };
const topic = (id: number, title: string) => ({ id, title, url: base + 'synthetic-board/topic-' + id + '/', lastPost: { date: { raw: 'Synthetic last activity' } } });
function fixture(pages: Record<number, { topics: ReturnType<typeof topic>[]; next: number | null }>) {
  const calls: number[] = [];
  const client = new ForumClient({ get: async () => { throw Error('No HTTP request is expected in this synthetic listing fixture'); }, status: () => ({}) });
  client.listTopics = async (options): Promise<any> => {
    const start = options.start ?? 0; calls.push(start);
    const value = pages[start];
    assert.ok(value, 'Only explicit synthetic continuation pages may be visited');
    return { topics: value.topics, source, pagination: { nextOffset: value.next } };
  };
  return { client, calls };
}

test('bounded title search handles Spanish accents, follows native offsets and deduplicates pinned topics', async () => {
  const { client, calls } = fixture({ 0: { topics: [topic(1, 'Guía de inyección SQL'), topic(2, 'HTTP overview')], next: 40 }, 40: { topics: [topic(1, 'Guía de inyección SQL'), topic(3, 'Inyección SQL avanzada')], next: 80 } });
  const result = await client.searchBoardTitles({ board: 205, query: 'inyeccion sql', maxPages: 2, maxResults: 1 });
  assert.deepEqual(calls, [0, 40]);
  assert.equal(result.method, 'bounded_board_title_scan');
  assert.equal(result.results.length, 1); assert.equal(result.results[0]?.id, 1);
  assert.equal(result.results[0]?.lastPost.date.raw, 'Synthetic last activity');
  assert.equal(result.results[0]?.source.fetchedAt, source.fetchedAt);
  assert.deepEqual(result.results[0]?.matchedTerms, ['inyeccion', 'sql']);
  assert.equal(result.coverage.distinctTopicsScanned, 3);
  assert.equal(result.coverage.matchingTopicsOnScannedPages, 2);
  assert.equal(result.coverage.matchingTopicsOmitted, 1);
  assert.equal(result.coverage.nextBoardOffset, 80);
  assert.equal(result.coverage.exhaustive, false);
  assert.equal(result.coverage.nativeFullTextSearch, false);
});

test('all and any title matches have explicit bounded semantics and never search message bodies', async () => {
  const { client } = fixture({ 0: { topics: [topic(1, 'SQL injection'), topic(2, 'XSS'), topic(3, 'HTTP headers')], next: null } });
  const any = await client.searchBoardTitles({ board: 205, query: 'SQL XSS', match: 'any', maxPages: 3 });
  assert.deepEqual(any.results.map(value => value.id), [1, 2]);
  assert.equal(any.coverage.pagesScanned, 1);
  assert.equal(any.coverage.nextBoardOffset, null);
  const all = await client.searchBoardTitles({ board: 205, query: 'SQL XSS' });
  assert.equal(all.results.length, 0);
  assert.equal(all.coverage.distinctTopicsScanned, 3);
  assert.equal(all.coverage.exhaustive, false);
});

test('invalid title-search requests fail before any listing or network read', async () => {
  const { client, calls } = fixture({});
  for (const options of [{ query: 'x' }, { query: 'xss\nother' }, { query: Array.from({ length: 17 }, (_, index) => String(index)).join(' ') }, { query: 'xss', maxPages: 4 }, { query: 'xss', maxResults: 121 }, { query: 'xss', match: 'invalid' }]) await assert.rejects(client.searchBoardTitles({ board: 205, ...options } as any), { code: 'INVALID_ARGUMENT' });
  assert.equal(calls.length, 0);
});

test('a header quick-search form cannot hide verification in the advanced native form', () => {
  const html = form() + form('<input name="identifier-hash-1108" value="private-value"><input name="search_vv[q][4]"><input name="search_vv[code]">');
  assert.throws(() => requireNativeSearchAccess(html, base), (error: unknown) => {
    const details = errorDetails(error);
    assert.equal(details.code, 'SEARCH_VERIFICATION_REQUIRED');
    assert.equal(details.details?.nativeSearchExecuted, false);
    assert.doesNotMatch(JSON.stringify(details), /private-value|1108|search_vv/);
    return true;
  });
});

test('a verified search guard returns before any native query is submitted', async () => {
  const paths: string[] = [];
  const client = new ForumClient({ get: async path => { paths.push(path); return { html: form('<input name="search_vv[q][4]">'), sourceUrl: base + 'index.php?action=search', fetchedAt: source.fetchedAt, cacheHit: false, encoding: 'utf-8' }; }, status: () => ({}) });
  await assert.rejects(client.search({ query: 'XSS' }), { code: 'SEARCH_VERIFICATION_REQUIRED' });
  assert.deepEqual(paths, ['/foro/index.php?action=search']);
});

test('quoted controls cannot create a verification requirement for the real native form', () => {
  const html = '<div id="forumposts">' + form('<input name="search_vv[q][4]">') + '</div>' + form('<input type="hidden" name="search_vv[token]" value="private">');
  assert.doesNotThrow(() => requireNativeSearchAccess(html, base));
});

test('off-origin forms and empty shells are explicit unavailable searches, never empty results', () => {
  for (const html of ['', '<title>Login</title>', '<form action="https://evil.test/foro/index.php?action=search2"><input name="search"></form>']) assert.throws(() => requireNativeSearchAccess(html, base), { code: 'SEARCH_UNAVAILABLE' });
});
