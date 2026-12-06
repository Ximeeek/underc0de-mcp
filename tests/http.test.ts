// All documents, IDs and routes in this file are synthetic transport fixtures.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ForumHttpClient, FORUM_ORIGIN, MAX_CACHE_BYTES, MAX_PENDING_REQUESTS, publicReadUrl } from '../src/http.js';
import { loadConfig, type Config } from '../src/config.js';

const fixture = '<html><head><title>Synthetic public forum</title></head><body id="bodyarea"><div class="post">Español: inyección</div></body></html>';
function config(overrides: Partial<Config> = {}): Config {
  return { ...loadConfig({}), requestIntervalMs: 0, maxRetries: 0, ...overrides };
}
function response(body = fixture, options: ResponseInit = {}): Response {
  return new Response(body, { ...options, headers: { 'content-type': 'text/html; charset=utf-8', ...options.headers } });
}
function fetcher(callback: (url: URL, init?: RequestInit) => Promise<Response> | Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => callback(new URL(String(input)), init)) as typeof fetch;
}
async function fails(code: string, task: Promise<unknown>) {
  await assert.rejects(task, (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === code);
}

test('allows only public read routes, preserving raw SMF query bytes', () => {
  for (const path of ['/foro/', '/foro/index.php', '/foro/search/', '/foro/synthetic-board/', '/foro/synthetic-board/synthetic-topic/', '/foro/synthetic-board/synthetic-topic/msg9876/', '/foro/index.php?board=7.40', '/foro/index.php?topic=1234.msg9876#msg9876', '/foro/index.php?action=.xml;sa=recent;board=7;type=rss2;limit=3', '/foro/index.php?action=search2;search=programaci%C3%B3n;start=25;brd[7]=7;sort=id_msg%7Cdesc', '/foro/index.php?action=search2;search=xss;sort=num_replies%7Cdesc']) {
    const parsed = publicReadUrl(path);
    assert.equal(parsed.origin, FORUM_ORIGIN);
    assert.equal(parsed.hash, '');
  }
  const path = '/foro/index.php?action=search2;search=programaci%C3%B3n';
  assert.equal(publicReadUrl(path).href, FORUM_ORIGIN + path);
});

test('rejects write actions, external URLs, credential paths and unexpected parameters', () => {
  for (const path of ['https://underc0de.org/', '//evil.test/', '/\\evil.test/', '/foro/index.php?action=post', '/foro/index.php?topic=1.0;action=remove', '/foro/index.php?topic=1.0%3Baction=remove', '/foro/index.php?action=search2;search=xss;sid=secret', '/foro/index.php?action=search2;search=xss;search=y', '/foro/index.php?action=.xml;sa=profile;u=1', '/foro/index.php?action=.xml;type=rss2;limit=100000', '/foro/index.php?action=dlattach;attach=1', '/foro/index.php?action=profile;u=1', '/foro/synthetic-board/?action=delete', '/seo4smf-redirect.php?b=7.0', '/foro/index.php?topic=1.0#anything', '/foro/index.php?action=search2;search=xss;brd[7]=44', '/foro/index.php?action=search2;search=xss;sort=drop|desc', '/foro/index.php?topic=0.0']) {
    assert.throws(() => publicReadUrl(path), (e: unknown) => !!e && typeof e === 'object' && 'code' in e && e.code === 'INVALID_URL', path);
  }
});

test('sends only anonymous GET, without cookies, and exposes provenance', async () => {
  const http = new ForumHttpClient(config(), fetcher((url, init) => {
    assert.equal(url.href, FORUM_ORIGIN + '/foro/');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.credentials, 'omit');
    const headers = new Headers(init?.headers);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('authorization'), false);
    assert.match(headers.get('user-agent')!, /^underc0de-mcp/);
    return response();
  }));
  const result = await http.get('/foro/');
  assert.equal(result.html, fixture);
  assert.equal(result.encoding, 'utf-8');
  assert.equal(result.cacheHit, false);
  assert.equal(result.sourceUrl, FORUM_ORIGIN + '/foro/');
  assert.ok(Number.isFinite(Date.parse(result.fetchedAt)));
  assert.equal(http.status().persistentStorage, false);
});

test('decodes ISO-8859-1 bytes as Windows-1252 without mojibake', async () => {
  const bytes = Buffer.from('<title>Espa\xf1ol, inyecci\xf3n \x80</title>', 'latin1');
  const http = new ForumHttpClient(config(), fetcher(() => new Response(bytes, { headers: { 'content-type': 'text/html; charset=ISO-8859-1' } })));
  const result = await http.get('/foro/');
  assert.equal(result.html, '<title>Español, inyección €</title>');
  assert.equal(result.encoding, 'windows-1252');
});

test('sniffs XML declaration or HTML charset when header omits encoding', async () => {
  for (const body of ['<?xml version="1.0" encoding="ISO-8859-1"?><rss><title>inyecci\xf3n</title></rss>', '<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-1"><title>inyecci\xf3n</title>']) {
    const http = new ForumHttpClient(config(), fetcher(() => new Response(Buffer.from(body, 'latin1'), { headers: { 'content-type': 'application/xml' } })));
    assert.match((await http.get('/foro/')).html, /inyección/);
  }
});

test('rejects malformed UTF-8 and unsupported encodings', async () => {
  await fails('INVALID_ENCODING', new ForumHttpClient(config(), fetcher(() => new Response(Uint8Array.of(0xff), { headers: { 'content-type': 'text/html; charset=utf-8' } }))).get('/foro/'));
  await fails('UNSUPPORTED_ENCODING', new ForumHttpClient(config(), fetcher(() => response('text', { headers: { 'content-type': 'text/html; charset=utf-16' } }))).get('/foro/'));
});

test('raw encoded search terms are not re-encoded during fetch', async () => {
  const path = '/foro/index.php?action=search2;search=programaci%C3%B3n;brd[7]=7';
  const http = new ForumHttpClient(config(), fetcher(url => { assert.equal(url.href, FORUM_ORIGIN + path); return response(); }));
  await http.get(path);
});

test('follows only bounded same-origin public SEO redirects', async () => {
  const paths: string[] = [];
  const http = new ForumHttpClient(config(), fetcher(url => {
    paths.push(url.pathname + url.search);
    if (paths.length === 1) return response('', { status: 302, headers: { location: '/foro/intermediate/' } });
    if (paths.length === 2) return response('', { status: 301, headers: { location: '/foro/synthetic-board/' } });
    return response();
  }));
  const result = await http.get('/foro/index.php?board=7.0');
  assert.equal(result.sourceUrl, FORUM_ORIGIN + '/foro/synthetic-board/');
  assert.equal(paths.length, 3);
  assert.equal(http.status().redirects, 2);
});

test('rejects off-origin, write-action and looping redirects', async () => {
  for (const location of ['https://evil.test/', 'http://underc0de.org/', '//evil.test/', '/foro/index.php?action=logout', '/foro/index.php?action=profile;u=1', '/foro/']) {
    const http = new ForumHttpClient(config(), fetcher(() => response('', { status: 302, headers: { location } })));
    await fails('UNSAFE_REDIRECT', http.get('/foro/'));
    assert.equal(http.status().networkRequests, 1);
  }
});

test('rejects excessive public redirect chains', async () => {
  let count = 0;
  const http = new ForumHttpClient(config(), fetcher(() => response('', { status: 302, headers: { location: '/foro/index.php?topic=' + (++count) + '.0' } })));
  await fails('UNSAFE_REDIRECT', http.get('/foro/'));
  assert.equal(http.status().networkRequests, 4);
});

test('caches in memory, returns copies, and fresh reads bypass cache', async () => {
  let calls = 0;
  const http = new ForumHttpClient(config(), fetcher(() => { calls++; return response(); }));
  const first = await http.get('/foro/');
  first.html = 'mutated';
  const second = await http.get('/foro/');
  assert.equal(second.html, fixture);
  assert.equal(second.cacheHit, true);
  assert.equal(calls, 1);
  await http.get('/foro/', { fresh: true });
  assert.equal(calls, 2);
  assert.ok(http.status().cacheBytes > 0);
  assert.equal(http.clearCache().clearedEntries, 1);
  assert.equal(http.status().cacheBytes, 0);
  await http.get('/foro/');
  assert.equal(calls, 3);
});

test('expires cache entries and observes entry limit', async () => {
  let calls = 0;
  const http = new ForumHttpClient(config({ cacheTtlMs: 10, maxCacheEntries: 1 }), fetcher(() => { calls++; return response(); }));
  await http.get('/foro/');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await http.get('/foro/')).cacheHit, false);
  await http.get('/foro/index.php?topic=1.0');
  assert.equal(http.status().cacheEntries, 1);
  await http.get('/foro/');
  assert.equal(calls, 4);
});

test('enforces aggregate serialized cache byte budget', async () => {
  const body = '<title>Test</title><div class="post">' + 'x'.repeat(4 * 1024 * 1024 - 100) + '</div>';
  const http = new ForumHttpClient(config(), fetcher(() => response(body)));
  for (let n = 1; n <= 9; n++) await http.get(`/foro/index.php?topic=${n}.0`);
  assert.ok(http.status().cacheBytes <= MAX_CACHE_BYTES);
  assert.ok(http.status().cacheEntries < 9);
});

test('coalesces identical pending requests and does not refill a cleared cache', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const http = new ForumHttpClient(config(), fetcher(async () => { calls++; await gate; return response(); }));
  const a = http.get('/foro/');
  const b = http.get('/foro/');
  http.clearCache();
  release();
  const [first, second] = await Promise.all([a, b]);
  assert.equal(first.html, second.html);
  assert.equal(calls, 1);
  assert.equal(http.status().deduplicatedRequests, 1);
  assert.equal(http.status().cacheEntries, 0);
});

test('bounds the number of pending unique reads', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const http = new ForumHttpClient(config(), fetcher(async () => { await gate; return response(); }));
  const pending = Array.from({ length: MAX_PENDING_REQUESTS }, (_, i) => http.get(`/foro/index.php?topic=${i + 1}.0`));
  await fails('CLIENT_BUSY', http.get('/foro/index.php?topic=999.0'));
  release();
  await Promise.all(pending);
  assert.equal(http.status().inFlightRequests, 0);
});

test('serializes and paces distinct network requests', async () => {
  const started: number[] = [];
  let active = 0;
  const http = new ForumHttpClient(config({ requestIntervalMs: 30 }), fetcher(async () => {
    assert.equal(++active, 1);
    started.push(Date.now());
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return response();
  }));
  await Promise.all([http.get('/foro/'), http.get('/foro/index.php?topic=1.0'), http.get('/foro/index.php?topic=2.0')]);
  assert.equal(started.length, 3);
  assert.ok(started[1]! - started[0]! >= 25);
  assert.ok(started[2]! - started[1]! >= 25);
});

test('respects 429 shared cooldown and never returns it as content', async () => {
  let calls = 0;
  const http = new ForumHttpClient(config(), fetcher(() => { calls++; return response('rate limited', { status: 429, headers: { 'retry-after': '120' } }); }));
  await fails('RATE_LIMITED', http.get('/foro/'));
  await fails('RATE_LIMITED', http.get('/foro/index.php?topic=1.0'));
  assert.equal(calls, 1);
  assert.ok(http.status().retryAfterMs > 119_000);
  assert.equal(http.status().cacheEntries, 0);
});

test('503 Retry-After also blocks later requests', async () => {
  let calls = 0;
  const date = new Date(Date.now() + 120_000).toUTCString();
  const http = new ForumHttpClient(config(), fetcher(() => { calls++; return response('', { status: 503, headers: { 'retry-after': date } }); }));
  await fails('UPSTREAM_UNAVAILABLE', http.get('/foro/'));
  await fails('UPSTREAM_UNAVAILABLE', http.get('/foro/index.php?topic=1.0'));
  assert.equal(calls, 1);
  assert.ok(http.status().retryAfterMs > 118_000);
});

test('retries a transient response within configured budget', async () => {
  let calls = 0;
  const http = new ForumHttpClient(config({ maxRetries: 1 }), fetcher(() => ++calls === 1 ? response('', { status: 503, headers: { 'retry-after': '0' } }) : response()));
  assert.equal((await http.get('/foro/')).html, fixture);
  assert.equal(calls, 2);
  assert.equal(http.status().retries, 1);
});

test('does not sleep for an excessive server retry request', async () => {
  const http = new ForumHttpClient(config({ maxRetries: 3 }), fetcher(() => response('', { status: 429, headers: { 'retry-after': '86400' } })));
  await fails('RATE_LIMITED', http.get('/foro/'));
  assert.equal(http.status().networkRequests, 1);
  assert.equal(http.status().retries, 0);
});

test('does not retry not-found, denied or login responses', async () => {
  for (const [status, code] of [[404, 'NOT_FOUND'], [410, 'NOT_FOUND'], [401, 'LOGIN_REQUIRED'], [403, 'ACCESS_DENIED'], [422, 'HTTP_ERROR']] as const) {
    const http = new ForumHttpClient(config({ maxRetries: 3 }), fetcher(() => response('private body', { status })));
    await fails(code, http.get('/foro/'));
    assert.equal(http.status().networkRequests, 1);
  }
});

test('rejects non-forum content type and empty pages', async () => {
  await fails('UNEXPECTED_CONTENT', new ForumHttpClient(config(), fetcher(() => response('{}', { headers: { 'content-type': 'application/json' } }))).get('/foro/'));
  await fails('UNEXPECTED_CONTENT', new ForumHttpClient(config(), fetcher(() => response(''))).get('/foro/'));
});

test('rejects declared oversized bodies without reading them', async () => {
  await fails('RESPONSE_TOO_LARGE', new ForumHttpClient(config({ maxResponseBytes: 100 }), fetcher(() => response('small', { headers: { 'content-length': '101' } }))).get('/foro/'));
});

test('rejects streamed bodies crossing the byte cap', async () => {
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(60)); controller.enqueue(new Uint8Array(60)); controller.close(); } });
  await fails('RESPONSE_TOO_LARGE', new ForumHttpClient(config({ maxResponseBytes: 100 }), fetcher(() => new Response(stream, { headers: { 'content-type': 'text/html' } }))).get('/foro/'));
});

test('bounds stalled fetch and stalled body reads with a timeout', async () => {
  const never = new Promise<Response>(() => {});
  await fails('TIMEOUT', new ForumHttpClient(config({ timeoutMs: 25 }), fetcher(() => never)).get('/foro/'));
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('<html>')); } });
  await fails('TIMEOUT', new ForumHttpClient(config({ timeoutMs: 25 }), fetcher(() => new Response(stream, { headers: { 'content-type': 'text/html' } }))).get('/foro/'));
});

test('detects genuine Cloudflare templates while allowing normal forum scripts and quoted challenges', async () => {
  const challenge = '<html><title>Just a moment...</title><form id="challenge-form"></form><script src="/cdn-cgi/challenge-platform/x"></script></html>';
  await fails('CHALLENGE_REQUIRED', new ForumHttpClient(config(), fetcher(() => response(challenge))).get('/foro/'));
  const normal = fixture + '<script src="/cdn-cgi/challenge-platform/x"></script>';
  assert.equal((await new ForumHttpClient(config(), fetcher(() => response(normal))).get('/foro/')).html, normal);
  const quoted = fixture.replace('Español: inyección', '&lt;form id="challenge-form"&gt; Cloudflare captcha');
  assert.equal((await new ForumHttpClient(config(), fetcher(() => response(quoted))).get('/foro/')).html, quoted);
});

test('sanitizes network failures without leaking exception text', async () => {
  const http = new ForumHttpClient(config(), fetcher(() => { throw new Error('SECRET cookie=123 local/path'); }));
  await assert.rejects(http.get('/foro/'), (e: unknown) => e instanceof Error && e.message === 'The public forum could not be reached.');
});
