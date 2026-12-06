import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig, validateHtmlSolverUrl, type Config } from '../src/config.js';
import { HtmlSolverClient } from '../src/html-solver.js';

// Synthetic documents only. These tests never contact a forum or launch a browser.
const HOME = 'https://underc0de.org/foro/';
const html = '<html><title>Underc0de</title><div id="boardindex_table">Synthetic board</div></html>';
const challenge = '<title>Just a moment...</title><form id="challenge-form"></form>';
const envelope = (overrides: Record<string, unknown> = {}) => ({ status: 'ok', solution: { url: HOME, status: 200, response: html, cookies: [{ name: 'private', value: 'never-export-me' }], ...overrides } });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json; charset=utf-8' } });
function fixture(handler: typeof fetch = async () => json(envelope()), overrides: Partial<Config> = {}) {
  const config = { ...loadConfig({ UNDERC0DE_HTML_SOLVER_URL: 'http://127.0.0.1:8191' }), requestIntervalMs: 0, ...overrides };
  return new HtmlSolverClient(config, handler);
}

test('solver configuration is opt-in, local-only and independent of browser/API configuration', () => {
  assert.equal(loadConfig({}).htmlSolverUrl, undefined);
  assert.equal(loadConfig({}).htmlSolverTimeoutMs, 60_000);
  assert.equal(validateHtmlSolverUrl('http://127.0.0.1:8191/'), 'http://127.0.0.1:8191/v1');
  assert.equal(validateHtmlSolverUrl('http://[::1]:8191/v1'), 'http://[::1]:8191/v1');
  assert.equal(validateHtmlSolverUrl(validateHtmlSolverUrl('http://127.0.0.1:80')), 'http://127.0.0.1:80/v1');
  assert.equal(loadConfig({ UNDERC0DE_TRANSPORT: 'solver', UNDERC0DE_HTML_SOLVER_URL: 'http://127.0.0.1:8191' }).transport, 'solver');
  assert.throws(() => loadConfig({ UNDERC0DE_TRANSPORT: 'solver' }), { code: 'INVALID_CONFIG' });
  for (const value of ['https://public-solver.test:8191', 'http://localhost:8191', 'http://127.1:8191', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://user:pass@127.0.0.1:8191', 'http://127.0.0.1:8191/v1?token=secret', 'http://127.0.0.1:8191/#x', 'http://127.0.0.1:8191/other', 'http://127.0.0.1:8191\n']) {
    assert.throws(() => validateHtmlSolverUrl(value), { code: 'INVALID_CONFIG' });
  }
  for (const value of ['0', '999', '120001', 'NaN']) assert.throws(() => loadConfig({ UNDERC0DE_HTML_SOLVER_TIMEOUT_MS: value }), { code: 'INVALID_CONFIG' });
});

test('HTML requests use a bounded local GET solve and never export cookies or synthetic HTTP status', async () => {
  const calls: unknown[] = [];
  const client = fixture(async (input, init) => {
    calls.push(input);
    assert.equal(input, 'http://127.0.0.1:8191/v1');
    assert.equal(init?.method, 'POST'); assert.equal(init?.redirect, 'error'); assert.equal(init?.credentials, 'omit');
    assert.equal(new Headers(init?.headers).has('cookie'), false);
    assert.deepEqual(JSON.parse(String(init?.body)), { cmd: 'request.get', url: HOME, maxTimeout: 60_000 });
    return json(envelope({ url: HOME + '?__cf_chl_tk=private-challenge-token' }));
  });
  const result = await client.get('/foro/');
  assert.equal(result.html, html); assert.equal(result.sourceUrl, HOME);
  assert.equal(result.transport, 'solver_html'); assert.equal(result.httpStatus, null); assert.equal(result.httpStatusSource, 'unknown');
  assert.ok(Number.isFinite(Date.parse(result.fetchedAt)));
  assert.doesNotMatch(JSON.stringify({ result, status: client.status() }), /never-export-me|private-challenge-token/);
  result.html = 'caller mutation';
  const cached = await client.get('/foro/');
  assert.equal(cached.html, html); assert.equal(cached.cacheHit, true); assert.equal(cached.fetchedAt, result.fetchedAt);
  await client.get('/foro/', { fresh: true });
  assert.equal(calls.length, 2);
  await client.close();
});

test('unsupported routes are rejected before contacting the helper', async () => {
  let calls = 0;
  const client = fixture(async () => { calls++; return json(envelope()); });
  for (const url of ['https://evil.test/foro/', '/foro/index.php?action=logout', '/foro/pm/', '/foro/index.php?action=post']) await assert.rejects(client.get(url), { code: 'INVALID_URL' });
  assert.equal(calls, 0);
  await client.close();
  await assert.rejects(client.get('/foro/'), { code: 'TRANSPORT_CLOSED' });
});

test('failed solves, challenge documents, login and unsafe final routes never become cached evidence', async () => {
  const cases: [unknown, string][] = [
    [{ status: 'error', message: 'secret driver path and token' }, 'HTML_SOLVER_FAILED'],
    [envelope({ response: challenge }), 'HTML_SOLVER_FAILED'],
    [envelope({ response: '<title>Login</title>' }), 'LOGIN_REQUIRED'],
    [envelope({ response: '' }), 'PAGE_UNAVAILABLE'],
    [envelope({ status: 503 }), 'PAGE_UNAVAILABLE'],
    [envelope({ url: 'https://evil.test/foro/' }), 'UNSAFE_REDIRECT'],
    [envelope({ url: 'https://underc0de.org/foro/index.php?action=logout' }), 'UNSAFE_REDIRECT'],
    [envelope({ status: '200' }), 'HTML_SOLVER_INVALID_RESPONSE'],
    [envelope({ response: null }), 'HTML_SOLVER_INVALID_RESPONSE'],
    [{ status: 'ok' }, 'HTML_SOLVER_INVALID_RESPONSE'],
    [null, 'HTML_SOLVER_INVALID_RESPONSE'],
  ];
  for (const [body, code] of cases) {
    const client = fixture(async () => json(body));
    await assert.rejects(client.get('/foro/'), error => {
      assert.equal((error as { code: string }).code, code);
      assert.doesNotMatch(String(error), /secret driver path|token/);
      return true;
    });
    assert.equal(client.status().cacheEntries, 0);
    await client.close();
  }
});

test('invalid JSON, transport failures and HTTP redirects are sanitized', async () => {
  const cases: [typeof fetch, string][] = [
    [async () => new Response('not json', { headers: { 'content-type': 'application/json' } }), 'HTML_SOLVER_INVALID_RESPONSE'],
    [async () => new Response('private response', { status: 500 }), 'HTML_SOLVER_UNAVAILABLE'],
    [async () => new Response('', { status: 302, headers: { location: 'https://evil.test/' } }), 'HTML_SOLVER_UNAVAILABLE'],
    [async () => { throw new Error('private cookie and driver path'); }, 'HTML_SOLVER_UNAVAILABLE'],
  ];
  for (const [handler, code] of cases) {
    const client = fixture(handler);
    await assert.rejects(client.get('/foro/'), error => {
      assert.equal((error as { code: string }).code, code);
      assert.doesNotMatch(String(error), /private/);
      return true;
    });
    await client.close();
  }
});

test('supported JSON solve errors retain timeout/failure semantics on HTTP errors without leaking diagnostics', async () => {
  for (const status of [200, 400, 408, 500, 504]) {
    for (const [message, code] of [
      ['Error solving the challenge. Timeout after 1.0 seconds.', 'HTML_SOLVER_TIMEOUT'],
      ['Error: Error solving the challenge. Timeout after 60 seconds.', 'HTML_SOLVER_TIMEOUT'],
      ['private driver path, cookie=private, token=private', 'HTML_SOLVER_FAILED'],
      ['private ' + 'x'.repeat(4096) + ' timeout', 'HTML_SOLVER_FAILED'],
      ['Unrecognized timeout private', 'HTML_SOLVER_FAILED'],
    ]) {
      const client = fixture(async () => new Response(JSON.stringify({ status: 'error', message, solution: { cookies: [{ value: 'private' }] } }), { status, headers: { 'content-type': 'application/json' } }));
      await assert.rejects(client.get('/foro/'), error => {
        assert.equal((error as { code: string }).code, code);
        assert.doesNotMatch(JSON.stringify(error) + String(error), /private|driver path|cookie=|token=/);
        return true;
      });
      assert.equal(client.status().cacheEntries, 0);
      await client.close();
    }
  }
});

test('non-success HTTP responses cannot present a successful solver envelope as forum evidence', async () => {
  for (const body of [envelope(), null, { status: 'unknown', message: 'private' }]) {
    const client = fixture(async () => new Response(JSON.stringify(body), { status: 500, headers: { 'content-type': 'application/json' } }));
    await assert.rejects(client.get('/foro/'), { code: 'HTML_SOLVER_UNAVAILABLE' });
    assert.equal(client.status().cacheEntries, 0);
    await client.close();
  }
});

test('rendered UTF-8 bytes and both declared and streamed envelope sizes are bounded', async () => {
  let cancelled = 0;
  const streamed = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(70_000)); }, cancel() { cancelled++; } });
  const clients = [
    fixture(async () => json(envelope({ response: 'é'.repeat(65) })), { maxResponseBytes: 128 }),
    fixture(async () => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '70000' } }), { maxResponseBytes: 128 }),
    fixture(async () => new Response(streamed, { headers: { 'content-type': 'application/json' } }), { maxResponseBytes: 128 }),
  ];
  for (const client of clients) {
    await assert.rejects(client.get('/foro/'), { code: 'RESPONSE_TOO_LARGE' });
    assert.equal(client.status().cacheEntries, 0);
    await client.close();
  }
  assert.equal(cancelled, 1);
});

test('reads serialize and a pending cache clear cannot be undone by older work', async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let active = 0, maxActive = 0;
  const client = fixture(async () => {
    maxActive = Math.max(maxActive, ++active); entered(); await gate; active--;
    return json(envelope());
  });
  const first = client.get('/foro/');
  await started;
  const second = client.get('/foro/index.php?board=1.0');
  client.clearCache();
  const closing = client.close();
  await assert.rejects(client.get('/foro/'), { code: 'TRANSPORT_CLOSED' });
  release(); await Promise.all([first, second, closing]);
  assert.equal(maxActive, 1); assert.equal(client.status().cacheEntries, 0); assert.equal(client.status().pendingReads, 0);
});

test('cache entry limits evict older HTML and rate limits prevent another solve', async () => {
  let calls = 0;
  const client = fixture(async () => { calls++; return json(envelope()); }, { maxCacheEntries: 1 });
  await client.get('/foro/'); await client.get('/foro/index.php?board=1.0'); await client.get('/foro/');
  assert.equal(calls, 3); assert.equal(client.status().cacheEntries, 1);
  await client.close();
  const limited = fixture(async () => json(envelope({ status: 429 })));
  await assert.rejects(limited.get('/foro/'), { code: 'RATE_LIMITED' });
  await assert.rejects(limited.get('/foro/'), { code: 'RATE_LIMITED' });
  assert.equal(limited.status().requests, 1);
  await limited.close();
});

test('a real deadline aborts stalled fetches and streamed bodies, even if fetch ignores abort', async () => {
  const signals: AbortSignal[] = [];
  let cancelled = 0;
  const clients = [
    fixture(async (_input, init) => { signals.push(init!.signal!); return new Promise<Response>(() => {}); }, { htmlSolverTimeoutMs: 1000 }),
    fixture(async (_input, init) => {
      signals.push(init!.signal!);
      return new Response(new ReadableStream({ start() {}, cancel() { cancelled++; } }), { headers: { 'content-type': 'application/json' } });
    }, { htmlSolverTimeoutMs: 1000 }),
  ];
  await Promise.all(clients.map(async client => {
    await assert.rejects(client.get('/foro/'), { code: 'HTML_SOLVER_TIMEOUT' });
    assert.equal(client.status().cacheEntries, 0);
    await client.close();
  }));
  assert.ok(signals.every(signal => signal.aborted)); assert.equal(cancelled, 1);
});

test('RSS reads unwrap the observed Chrome text viewer once without changing forum code blocks', async () => {
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>RSS é</title><item><description><![CDATA[<p>A &amp; B</p>]]></description></item></channel></rss>';
  const escaped = xml.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const viewer = '<html><head><meta name="color-scheme" content="light dark"></head><body><pre style="white-space: pre-wrap;">' + escaped + '</pre></body></html>';
  const client = fixture(async () => json(envelope({ response: viewer })));
  assert.equal((await client.get('/foro/index.php?action=.xml;sa=recent;type=rss2;limit=3')).html, xml);
  assert.equal((await client.get('/foro/index.php?topic=1.0')).html, viewer);
  await client.close();
  const raw = fixture(async () => json(envelope({ response: xml })));
  assert.equal((await raw.get('/foro/index.php?action=.xml;type=rss2')).html, xml);
  await raw.close();
});
