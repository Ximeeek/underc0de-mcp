import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import type { Page } from 'playwright-core';
import { readInBrowser } from '../src/browser-read.js';

const HOME = 'https://underc0de.org/foro/';
const TARGET = HOME + 'index.php?topic=1.0';
function response(body: BodyInit | null = '<title>Underc0de</title>', init: ResponseInit = {}, url = TARGET): Response {
  const result = new Response(body, { ...init, headers: { 'content-type': 'text/html; charset=utf-8', ...init.headers } });
  Object.defineProperty(result, 'url', { value: url });
  return result;
}
function fixture(fetchImpl: typeof fetch, options: { url?: string; innerOrigin?: string } = {}) {
  let evaluations = 0;
  const page = {
    url: () => options.url ?? HOME,
    evaluate: async (fn: (...args: unknown[]) => unknown, args: unknown) => {
      evaluations++;
      const execute = runInNewContext('(' + fn.toString() + ')', { fetch: fetchImpl, location: { origin: options.innerOrigin ?? 'https://underc0de.org' }, URL, AbortController, TextDecoder, Uint8Array, Date, setTimeout, clearTimeout });
      return execute(args);
    },
  } as unknown as Page;
  return { page, evaluations: () => evaluations };
}

test('same-origin fetch is a read-only GET with browser-owned credentials, strict redirects and revalidation', async () => {
  let calls = 0;
  const f = fixture((async (input, init) => {
    calls++;
    assert.equal(input, TARGET);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-cache');
    const headers = new Headers(init?.headers);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('user-agent'), false);
    return response();
  }) as typeof fetch);
  const result = await readInBrowser(f.page, '/foro/index.php?topic=1.0', 1000, true, 65536);
  assert.equal(result.ok, true);
  if (result.ok) { assert.equal(result.url, TARGET); assert.equal(result.status, 200); assert.equal(result.encoding, 'utf-8'); assert.ok(Number.isFinite(Date.parse(result.fetchedAt))); }
  assert.equal(calls, 1);
});

test('allowlist and origin checks happen before any browser evaluation or network request', async () => {
  const f = fixture((async () => { throw Error('must not fetch'); }) as typeof fetch);
  for (const url of ['https://evil.test/', '//evil.test/', '/foro/index.php?action=post', '/foro/index.php?action=logout', '/foro/index.php?topic=1.0;sid=secret', 'https://user:pass@underc0de.org/foro/']) await assert.rejects(readInBrowser(f.page, url, 1000, false, 65536), { code: 'INVALID_URL' });
  assert.equal(f.evaluations(), 0);
  const blank = fixture((async () => { throw Error('must not fetch'); }) as typeof fetch, { url: 'about:blank' });
  assert.equal((await readInBrowser(blank.page, TARGET, 1000, false, 65536)).ok, false);
  assert.equal(blank.evaluations(), 0);
  const race = fixture((async () => { throw Error('must not fetch'); }) as typeof fetch, { innerOrigin: 'https://evil.test' });
  assert.equal((await readInBrowser(race.page, TARGET, 1000, false, 65536)).ok, false);
});

test('browser fetch rejects foreign, changed-route and opaque redirects without returning their content', async () => {
  for (const destination of ['https://evil.test/private', HOME + 'index.php?action=logout', HOME + 'index.php?topic=2.0']) {
    const f = fixture((async () => response('not returned', {}, destination)) as typeof fetch);
    assert.equal((await readInBrowser(f.page, TARGET, 1000, false, 65536)).ok, false);
  }
  const redirected = response('not returned');
  Object.defineProperty(redirected, 'redirected', { value: true });
  const f = fixture((async () => redirected) as typeof fetch);
  const result = await readInBrowser(f.page, TARGET, 1000, false, 65536);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'unsafe_redirect');
});

test('streaming byte budget cancels an oversized decompressed body and rejects declared oversize', async () => {
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(40)); controller.enqueue(new Uint8Array(40)); },
    cancel() { cancelled++; },
  });
  const f = fixture((async () => response(stream)) as typeof fetch);
  const result = await readInBrowser(f.page, TARGET, 1000, false, 64);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'too_large');
  assert.equal(cancelled, 1);
  const declared = fixture((async () => response('x', { headers: { 'content-type': 'text/html', 'content-length': '1000000' } })) as typeof fetch);
  const headerResult = await readInBrowser(declared.page, TARGET, 1000, false, 64);
  assert.equal(headerResult.ok, false);
  if (!headerResult.ok) assert.equal(headerResult.reason, 'too_large');
});

test('timeout aborts a stuck fetch and cancels a body that never finishes', async () => {
  let signal: AbortSignal | undefined;
  const stuck = fixture((async (_input, init) => { signal = init?.signal ?? undefined; return new Promise<Response>(() => {}); }) as typeof fetch);
  const result = await readInBrowser(stuck.page, TARGET, 15, false, 65536);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'timeout');
  assert.equal(signal?.aborted, true);
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Uint8Array.of(1)); }, cancel() { cancelled++; } });
  const body = fixture((async () => response(stream)) as typeof fetch);
  const bodyResult = await readInBrowser(body.page, TARGET, 15, false, 65536);
  assert.equal(bodyResult.ok, false);
  if (!bodyResult.ok) assert.equal(bodyResult.reason, 'timeout');
  assert.equal(cancelled, 1);
});

test('browser reads preserve challenge/rate signals without exposing cookies or unrelated headers', async () => {
  const f = fixture((async () => response('<title>Just a moment...</title>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge', 'retry-after': '12', 'set-cookie': 'private=do-not-return', 'authorization': 'secret-value' } })) as typeof fetch);
  const result = await readInBrowser(f.page, TARGET, 1000, false, 65536);
  assert.equal(result.ok, true);
  if (result.ok) { assert.equal(result.cloudflareChallenge, true); assert.equal(result.status, 403); assert.equal(result.retryAfter, '12'); }
  assert.equal(JSON.stringify(result).includes('do-not-return'), false);
  assert.equal(JSON.stringify(result).includes('secret-value'), false);
});

test('HTML and RSS encodings are decoded explicitly and malformed encodings fail', async () => {
  const latin1 = fixture((async () => response(Buffer.from('<title>inyecci\xf3n</title>', 'latin1'), { headers: { 'content-type': 'text/html; charset=ISO-8859-1' } })) as typeof fetch);
  const decoded = await readInBrowser(latin1.page, TARGET, 1000, false, 65536);
  assert.equal(decoded.ok, true);
  if (decoded.ok) { assert.equal(decoded.html, '<title>inyección</title>'); assert.equal(decoded.encoding, 'windows-1252'); }
  const rss = fixture((async () => response('<?xml version="1.0"?><rss><channel/></rss>', { headers: { 'content-type': 'application/rss+xml; charset=UTF-8' } })) as typeof fetch);
  assert.equal((await readInBrowser(rss.page, TARGET, 1000, false, 65536)).ok, true);
  for (const item of [response(Uint8Array.of(0xff), { headers: { 'content-type': 'text/html; charset=utf-8' } }), response('x', { headers: { 'content-type': 'text/html; charset=utf-16' } })]) {
    const f = fixture((async () => item) as typeof fetch);
    const result = await readInBrowser(f.page, TARGET, 1000, false, 65536);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'invalid_encoding');
  }
});

test('binary content and browser/network failures provide explicit fallback reasons', async () => {
  const binary = fixture((async () => response('binary', { headers: { 'content-type': 'application/octet-stream' } })) as typeof fetch);
  const result = await readInBrowser(binary.page, TARGET, 1000, false, 65536);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'not_html');
  const failed = fixture((async () => { throw Error('network error with private detail'); }) as typeof fetch);
  const failure = await readInBrowser(failed.page, TARGET, 1000, false, 65536);
  assert.equal(failure.ok, false);
  assert.equal(JSON.stringify(failure).includes('private detail'), false);
});
