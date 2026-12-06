import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig, type Config } from '../src/config.js';
import { ForumError } from '../src/errors.js';
import { ForumTransport } from '../src/transport.js';
import type { ForumHttpClient, HttpResult } from '../src/http.js';
import type { BrowserSession } from '../src/browser.js';

const result = (path: string): HttpResult => ({ html: '<title>Synthetic document</title>', sourceUrl: 'https://underc0de.org' + path, fetchedAt: '2026-12-06T12:00:00.000Z', encoding: 'utf-8', cacheHit: false });
function fixture(options: { config?: Partial<Config>; httpError?: string; read?: (path: string) => Promise<HttpResult> } = {}) {
  const calls = { http: [] as string[], browser: [] as string[], closes: 0, sessionCloses: 0 };
  const http = { get: async (path: string) => { calls.http.push(path); if (options.httpError) throw new ForumError(options.httpError, 'Synthetic upstream failure.'); return result(path); }, clearCache: () => ({ clearedEntries: 0 }), status: () => ({ networkRequests: calls.http.length }) } as unknown as ForumHttpClient;
  const browser = {
    read: async (path: string) => { calls.browser.push(path); return options.read ? options.read(path) : { ...result(path), transport: 'browser_navigation' as const }; },
    cacheStats: () => ({ entries: 0, bytes: 0 }), status: async () => ({ state: 'not_started' }), openSession: async () => ({ state: 'ready' }),
    closeSession: async () => { calls.sessionCloses++; return { closed: true }; }, close: async () => { calls.closes++; },
  } as unknown as BrowserSession;
  return { transport: new ForumTransport({ ...loadConfig({}), ...options.config }, { http, browser }), calls };
}

test('HTTP-only mode never silently starts a browser or retries an admission failure there', async () => {
  const { transport, calls } = fixture({ config: { transport: 'http' }, httpError: 'CHALLENGE_REQUIRED' });
  await assert.rejects(transport.get('/foro/'), { code: 'CHALLENGE_REQUIRED' });
  assert.equal(calls.http.length, 1); assert.equal(calls.browser.length, 0);
  await transport.close();
});

test('auto falls back once after typed site admission failure and retains explicit browser provenance', async () => {
  const { transport, calls } = fixture({ httpError: 'CHALLENGE_REQUIRED' });
  const first = await transport.get('/foro/');
  await transport.get('/foro/index.php?topic=1.0');
  assert.equal(first.transport, 'browser_navigation');
  assert.equal(calls.http.length, 1); assert.equal(calls.browser.length, 2);
  assert.equal(transport.status().browserFallbackTriggered, true);
  assert.equal(transport.status().cookiesExported, false);
  await transport.close();
});

test('ordinary errors never cause an unrequested browser fallback', async () => {
  for (const httpError of ['NOT_FOUND', 'RATE_LIMITED', 'UPSTREAM_UNAVAILABLE', 'NETWORK_ERROR', 'LOGIN_REQUIRED']) {
    const { transport, calls } = fixture({ httpError });
    await assert.rejects(transport.get('/foro/'), { code: httpError });
    assert.equal(calls.browser.length, 0);
    await transport.close();
  }
});

test('the adapter preserves backend provenance without adding another content cache', async () => {
  const { transport, calls } = fixture({ config: { transport: 'browser', maxCacheEntries: 1 } });
  const first = await transport.get('/foro/'); first.html = 'caller mutation';
  const second = await transport.get('/foro/');
  assert.match(second.html, /Synthetic/); assert.equal(second.cacheHit, false); assert.equal(second.fetchedAt, '2026-12-06T12:00:00.000Z');
  await transport.get('/foro/', { fresh: true });
  assert.equal(calls.browser.length, 3);
  await transport.get('/foro/index.php?topic=1.0');
  assert.equal(transport.status().cacheLimits.combinedSerializedBytesUpperBound, 64 * 1024 * 1024);
  await transport.close();
});

test('pending identical reads coalesce and clearing a session cannot refill its cache from old work', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { transport, calls } = fixture({ config: { transport: 'browser' }, read: async path => { await gate; return result(path); } });
  const first = transport.get('/foro/');
  const second = transport.get('/foro/');
  await transport.closeSession(); release();
  await Promise.all([first, second]);
  assert.equal(calls.browser.length, 1);
  assert.equal(calls.sessionCloses, 1);
  assert.equal(transport.status().browserCache.entries, 0);
  await transport.close();
});

test('fixed origin and read route validation occurs before either transport is called', async () => {
  const { transport, calls } = fixture({ config: { transport: 'browser' } });
  for (const path of ['https://evil.test/', '//evil.test/', '/foro/index.php?action=logout', '/foro/post/', '/foro/pm/']) await assert.rejects(transport.get(path), { code: 'INVALID_URL' });
  assert.equal(calls.http.length + calls.browser.length, 0);
  await transport.close();
});

test('an unresolved browser challenge is never cached as forum evidence', async () => {
  const { transport, calls } = fixture({ config: { transport: 'browser' }, read: async () => { throw new ForumError('CHALLENGE_REQUIRED', 'Synthetic challenge.'); } });
  await assert.rejects(transport.get('/foro/'), { code: 'CHALLENGE_REQUIRED' });
  await assert.rejects(transport.get('/foro/'), { code: 'CHALLENGE_REQUIRED' });
  assert.equal(calls.browser.length, 2); assert.equal(transport.status().browserCache.entries, 0);
  await transport.close();
});

test('closing waits for pending work and rejects later reads', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { transport, calls } = fixture({ config: { transport: 'browser' }, read: async path => { await gate; return result(path); } });
  const read = transport.get('/foro/');
  const closing = transport.close();
  await assert.rejects(transport.get('/foro/index.php?topic=2.0'), { code: 'TRANSPORT_CLOSED' });
  assert.equal(calls.closes, 0); release();
  await Promise.all([read, closing]);
  assert.equal(calls.closes, 1); assert.equal(transport.status().browserCache.entries, 0);
});
