import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { BrowserSession, browserAccess, browserEndpoint, browserNavigationAllowed, browserRetryAfter, resolveCdpEndpoint } from '../src/browser.js';
import { loadConfig, validateCdpEndpoint, type Config } from '../src/config.js';
import type { BrowserReadResult } from '../src/browser-read.js';
import { writeSessionCheckpoint } from '../src/session-checkpoint.js';

const HOME = 'https://underc0de.org/foro/';
const readableHtml = '<html><head><title>Underc0de</title></head><body><header><a href="/foro/index.php?action=login">Login</a></header><div id="boardindex_table">Public board</div></body></html>';
const challengeHtml = '<html><head><title>Just a moment...</title></head><body><form id="challenge-form"></form><script src="/cdn-cgi/challenge-platform/test.js"></script></body></html>';

class FakePage extends EventEmitter {
  currentUrl = HOME;
  html = readableHtml;
  status = 200;
  navigations = 0;
  throwOnSetup = false;
  gate?: Promise<void>;
  headless = false;
  browserFetches = 0;
  fetchResult: BrowserReadResult = { ok: false, reason: 'network_error' };
  routeHandler?: (route: unknown) => Promise<void>;
  onGoto?: () => Promise<void>;
  afterGotoResponse?: () => Promise<void>;
  contentReads = 0;
  routeInstalls = 0;
  timeOrigin = Date.now() - 1000;
  performanceStatus = 0;
  metadataGate?: Promise<void>;
  closed = false;
  url() { return this.currentUrl; }
  isClosed() { return this.closed; }
  setDefaultTimeout() { if (this.throwOnSetup) throw new Error('fixture setup error'); }
  async content() { this.contentReads++; await this.gate; return this.html; }
  async evaluate(_fn?: unknown, args?: { target?: string }) {
    if (args?.target) { this.browserFetches++; return this.fetchResult; }
    await this.metadataGate;
    return { origin: this.timeOrigin, status: this.performanceStatus };
  }
  mainFrame() { return this; }
  async route(_pattern: string, callback: (route: unknown) => Promise<void>) { this.routeInstalls++; this.routeHandler = callback; }
  async unroute() { this.routeHandler = undefined; }
  response(headers: Record<string, string> = {}) {
    const status = this.status, url = this.currentUrl;
    return { request: () => ({ isNavigationRequest: () => true }), frame: () => this, status: () => status, headers: () => ({ 'content-type': 'text/html; charset=utf-8', ...headers }), url: () => url, ok: () => status >= 200 && status < 300 };
  }
  report(status: number, headers: Record<string, string> = {}) { this.status = status; this.emit('response', this.response(headers)); }
  async goto(url: string) { this.currentUrl = url; this.navigations++; await this.onGoto?.(); const response = this.response(); this.emit('response', response); await this.afterGotoResponse?.(); return response; }
}

async function fixture(overrides: Partial<Config> = {}, attachment?: 'profile' | 'cdp') {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-browser-test-'));
  const config: Config = { ...loadConfig({ UNDERC0DE_DATA_DIR: directory }), requestIntervalMs: 0, challengeWaitMs: 0, ...overrides };
  const profile = path.join(directory, attachment === 'profile' ? 'explicit-personal-profile' : 'chrome-profile');
  if (attachment === 'profile') config.attachProfileDir = profile;
  if (attachment === 'cdp') config.cdpEndpoint = 'ws://127.0.0.1:1024/devtools/browser/fixture-endpoint';
  if (attachment !== 'cdp') {
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, 'DevToolsActivePort'), '1024\n/devtools/browser/fixture-endpoint\n');
  }
  const page = new FakePage();
  const pages = [page];
  const metrics = { connections: 0, disconnects: 0, closes: 0, launches: 0 };
  const emitter = new EventEmitter();
  let connected = false;
  const browser = Object.assign(emitter, {
    isConnected: () => connected,
    contexts: () => [{ pages: () => pages as unknown as Page[], newPage: async () => { const next = new FakePage(); pages.push(next); return next as unknown as Page; } }],
    newBrowserCDPSession: async () => ({ send: async (command: string) => { if (command === 'Browser.close') { metrics.closes++; connected = false; } return { userAgent: page.headless ? 'HeadlessChrome/fixture' : 'Chrome/fixture' }; }, detach: async () => {} }),
    close: async () => { metrics.disconnects++; connected = false; },
  }) as unknown as Browser;
  const createSession = () => new BrowserSession(config, {
    connect: async endpoint => { assert.equal(endpoint, 'ws://127.0.0.1:1024/devtools/browser/fixture-endpoint'); metrics.connections++; connected = true; return browser; },
    launch: () => { metrics.launches++; throw new Error('No real browser may be launched by an offline test'); },
    locateExecutable: () => 'fixture-browser',
  });
  const session = createSession();
  return { directory, profile, config, page, pages, metrics, session, createSession, cleanup: async () => { await session.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('closing the selected tab reuses its browser connection and releases all old listeners', async () => {
  for (const attachment of [undefined, 'profile', 'cdp'] as const) {
    const f = await fixture({}, attachment);
    try {
      assert.equal((await f.session.openSession()).state, 'ready');
      assert.equal(f.page.listenerCount('response'), 1);
      f.page.closed = true;
      assert.equal((await f.session.openSession()).state, 'ready');
      assert.equal(f.pages.length, 2);
      assert.equal(f.metrics.connections, 1, 'replacing a tab must not create another CDP client');
      assert.equal(f.page.listenerCount('response'), 0);
      assert.equal(f.page.listenerCount('download'), 0);
      assert.equal(f.page.routeHandler, undefined);
      assert.equal(f.pages[1]!.listenerCount('response'), 1);
      await f.session.close();
      assert.equal(f.metrics.disconnects, 1);
      assert.equal(f.metrics.closes, 0, 'tab replacement and disconnect must retain the running browser');
      assert.equal(f.pages[1]!.listenerCount('response'), 0);
      await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
    } finally { await f.cleanup(); }
  }
});

test('browser configuration validates explicit modes and keeps engine profiles separate', () => {
  const config = loadConfig({});
  assert.equal(config.transport, 'auto');
  assert.equal(config.browserEngine, 'chromium');
  assert.equal(config.headless, true);
  assert.equal(config.keepBrowserAlive, true);
  assert.equal(config.browserFetch, true);
  assert.equal(path.isAbsolute(config.dataDir), true);
  assert.equal(loadConfig({ UNDERC0DE_BROWSER_ENGINE: 'camoufox' }).keepBrowserAlive, false);
  for (const env of [
    { UNDERC0DE_TRANSPORT: 'proxy' }, { UNDERC0DE_HEADLESS: 'yes' }, { UNDERC0DE_KEEP_BROWSER_ALIVE: '1' },
    { UNDERC0DE_BROWSER_ENGINE: 'stealth' }, { UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_KEEP_BROWSER_ALIVE: 'true' },
    { UNDERC0DE_DATA_DIR: 'relative-profile' }, { UNDERC0DE_CHROME_PATH: 'chrome' }, { UNDERC0DE_DATA_DIR: path.parse(config.dataDir).root },
    { UNDERC0DE_CHALLENGE_WAIT_MS: '999999' }, { UNDERC0DE_CAMOUFOX_EXECUTABLE: 'relative-executable' },
    { UNDERC0DE_ATTACH_PROFILE_DIR: 'relative-profile' }, { UNDERC0DE_BROWSER_FETCH: 'yes' },
    { UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_ATTACH_PROFILE_DIR: config.dataDir },
    { UNDERC0DE_ATTACH_PROFILE_DIR: config.dataDir, UNDERC0DE_DATA_DIR: config.dataDir },
    { UNDERC0DE_ATTACH_PROFILE_DIR: config.dataDir, UNDERC0DE_DATA_DIR: path.join(config.dataDir, 'nested-lock-directory') },
    { UNDERC0DE_CDP_ENDPOINT: 'http://example.com:9222' },
    { UNDERC0DE_CDP_ENDPOINT: 'http://127.0.0.1:9222', UNDERC0DE_ATTACH_PROFILE_DIR: config.dataDir },
    { UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_CDP_ENDPOINT: 'http://127.0.0.1:9222' },
  ]) assert.throws(() => loadConfig(env), { code: 'INVALID_CONFIG' });
});

test('explicit CDP configuration permits only bounded localhost browser endpoints', () => {
  assert.deepEqual(validateCdpEndpoint('http://127.0.0.1:9222/'), { transport: 'http', port: 9222 });
  assert.deepEqual(validateCdpEndpoint('ws://127.0.0.1:9222/devtools/browser/abc-123'), { transport: 'ws', port: 9222 });
  for (const input of ['http://localhost:9222', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:9222/json/version', 'http://user:pass@127.0.0.1:9222', 'http://127.0.0.1:9222?x=1', 'http://127.0.0.1:9222#fragment', 'wss://127.0.0.1:9222/devtools/browser/a', 'ws://127.0.0.1:9222/devtools/page/a', 'ws://evil.test:9222/devtools/browser/a']) assert.throws(() => validateCdpEndpoint(input), { code: 'INVALID_CONFIG' });
});

test('HTTP CDP discovery validates its advertised websocket before any browser connection', async () => {
  let calls = 0;
  const fetcher: typeof fetch = (async (input, init) => {
    calls++;
    assert.equal(input, 'http://127.0.0.1:9222/json/version');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    assert.equal(new Headers(init?.headers).has('cookie'), false);
    return new Response(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/safe-123' }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  assert.equal(await resolveCdpEndpoint('http://127.0.0.1:9222/', 1000, fetcher), 'ws://127.0.0.1:9222/devtools/browser/safe-123');
  assert.equal(await resolveCdpEndpoint('ws://127.0.0.1:9222/devtools/browser/direct', 1000, fetcher), 'ws://127.0.0.1:9222/devtools/browser/direct');
  assert.equal(calls, 1);
  for (const advertised of ['ws://evil.test:9222/devtools/browser/a', 'ws://localhost:9222/devtools/browser/a', 'ws://127.0.0.1:9333/devtools/browser/a', 'http://127.0.0.1:9222', 'ws://127.0.0.1:9222/devtools/page/a']) {
    const foreign: typeof fetch = (async () => new Response(JSON.stringify({ webSocketDebuggerUrl: advertised }), { headers: { 'content-type': 'application/json' } })) as typeof fetch;
    await assert.rejects(resolveCdpEndpoint('http://127.0.0.1:9222', 1000, foreign), { code: 'BROWSER_NOT_ATTACHABLE' });
  }
});

test('CDP discovery has bounded response bytes, strict redirects and a real timeout', async () => {
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(65537)); }, cancel() { cancelled++; } });
  const oversized: typeof fetch = (async () => new Response(stream, { headers: { 'content-type': 'application/json' } })) as typeof fetch;
  await assert.rejects(resolveCdpEndpoint('http://127.0.0.1:9222', 1000, oversized), { code: 'BROWSER_NOT_ATTACHABLE' });
  assert.equal(cancelled, 1);
  const redirect: typeof fetch = (async () => new Response('', { status: 302, headers: { location: 'http://evil.test/', 'content-type': 'application/json' } })) as typeof fetch;
  await assert.rejects(resolveCdpEndpoint('http://127.0.0.1:9222', 1000, redirect), { code: 'BROWSER_NOT_ATTACHABLE' });
  let signal: AbortSignal | undefined;
  const stuck: typeof fetch = (async (_input, init) => { signal = init?.signal ?? undefined; return new Promise<Response>(() => {}); }) as typeof fetch;
  await assert.rejects(resolveCdpEndpoint('http://127.0.0.1:9222', 15, stuck), { code: 'BROWSER_NOT_ATTACHABLE' });
  assert.equal(signal?.aborted, true);
});

test('debugging endpoint parser is confined to a bounded loopback websocket', () => {
  assert.equal(browserEndpoint('1234\n/devtools/browser/uuid-123\n'), 'ws://127.0.0.1:1234/devtools/browser/uuid-123');
  for (const raw of ['0\n/devtools/browser/a', '65536\n/devtools/browser/a', 'x\n/devtools/browser/a', '80\nws://evil.test/a', '80\n/devtools/page/a', '80\n/devtools/browser/a\nextra', '80\n/devtools/browser/../escape']) assert.equal(browserEndpoint(raw), null);
});

test('browser navigation allows only fixed-origin public GET routes and normal same-origin verification', () => {
  assert.equal(browserNavigationAllowed(HOME), true);
  assert.equal(browserNavigationAllowed(HOME + 'index.php?topic=10.0'), true);
  assert.equal(browserNavigationAllowed('https://underc0de.org/cdn-cgi/challenge-platform/h/g/test', 'POST'), true);
  for (const [url, method] of [
    [HOME, 'POST'], ['https://evil.test/foro/', 'GET'], [HOME + 'index.php?action=logout', 'GET'],
    [HOME + 'index.php?action=post', 'GET'], [HOME + 'index.php?action=dlattach;attach=1', 'GET'],
    ['https://underc0de.org@evil.test/foro/', 'GET'], ['http://underc0de.org/foro/', 'GET'],
    ['https://evil.test/cdn-cgi/challenge-platform/test', 'POST'],
  ]) assert.equal(browserNavigationAllowed(url!, method), false, url);
});

test('challenge pages remain access failures while healthy Cloudflare scripts do not imply a challenge', () => {
  assert.equal(browserAccess(challengeHtml, 403), 'challenge');
  assert.equal(browserAccess(readableHtml, 200, true), 'challenge');
  assert.equal(browserAccess('<title>Underc0de</title><div id="forumposts">Content</div><script src="/cdn-cgi/challenge-platform/test.js"></script>', 200), 'ready');
  assert.equal(browserAccess(readableHtml, 429), 'rate_limited');
  assert.equal(browserAccess('<title>Iniciar sesión</title>', 200), 'login_required');
  assert.equal(browserAccess(readableHtml, 403), 'unavailable');
  assert.equal(browserAccess('', 200), 'unavailable');
});

test('Retry-After supports seconds and dates with a bounded cooldown', () => {
  assert.equal(browserRetryAfter('1.5', 0), 1500);
  assert.equal(browserRetryAfter('Thu, 01 Jan 1970 00:00:03 GMT', 1000), 2000);
  assert.equal(browserRetryAfter('Thu, 01 Jan 1970 00:00:01 GMT', 2000), 0);
  assert.equal(browserRetryAfter(undefined, 0), 60_000);
  assert.equal(browserRetryAfter('nonsense', 0), 60_000);
  assert.equal(browserRetryAfter('999999999999', 0), 7 * 24 * 60 * 60 * 1000);
});

test('status alone neither starts a browser nor creates a profile directory', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-status-test-'));
  const absent = path.join(directory, 'not-created');
  const session = new BrowserSession(loadConfig({ UNDERC0DE_DATA_DIR: absent }), { launch: () => { throw new Error('must not launch'); } });
  try {
    assert.equal((await session.status()).state, 'not_started');
    await assert.rejects(stat(absent), { code: 'ENOENT' });
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('startup failure releases its own lock, preserves a reused browser and leaves the queue recoverable', async () => {
  const f = await fixture();
  try {
    f.page.throwOnSetup = true;
    await assert.rejects(f.session.openSession(), { code: 'BROWSER_START_FAILED' });
    await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
    assert.equal(f.metrics.closes, 0);
    f.page.throwOnSetup = false;
    assert.equal((await f.session.openSession()).state, 'ready');
    assert.equal((await f.session.status()).authenticated, false);
    assert.equal(f.metrics.launches, 0);
    await f.session.close();
    assert.equal(f.metrics.closes, 0, 'ordinary disconnect must retain a dedicated Chromium session when configured');
    await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

test('an existing owner lock is not removed or stolen', async () => {
  const f = await fixture();
  const owner = JSON.stringify({ pid: process.pid, token: 'different-owner' });
  try {
    await writeFile(path.join(f.directory, 'session.lock'), owner);
    await assert.rejects(f.session.openSession(), { code: 'SESSION_BUSY' });
    await f.session.close();
    assert.equal(await readFile(path.join(f.directory, 'session.lock'), 'utf8'), owner);
    assert.equal(f.metrics.connections, 0);
  } finally { await f.cleanup(); }
});

test('retries preserve an existing challenge and read the solved document without another navigation', async () => {
  const f = await fixture();
  try {
    f.page.html = challengeHtml;
    assert.equal((await f.session.openSession()).state, 'challenge');
    await assert.rejects(f.session.read('/foro/', { fresh: true }), { code: 'CHALLENGE_REQUIRED' });
    assert.equal(f.page.navigations, 0);
    f.page.html = readableHtml;
    f.page.report(200);
    const solved = await f.session.read('/foro/', { fresh: true });
    assert.equal(solved.transport, 'existing_document');
    assert.equal(solved.html, readableHtml);
    assert.equal(f.page.navigations, 0);
  } finally { await f.cleanup(); }
});

test('a challenge blocks different queued URLs without resetting the verification document', async () => {
  const f = await fixture();
  try {
    f.page.html = challengeHtml;
    await f.session.openSession();
    const results = await Promise.allSettled([
      f.session.read('/foro/index.php?topic=21.0', { fresh: true }),
      f.session.read('/foro/index.php?board=205.0'),
      f.session.read('/foro/index.php?action=search', { fresh: true }),
    ]);
    for (const result of results) {
      assert.equal(result.status, 'rejected');
      if (result.status === 'rejected') {
        assert.equal(result.reason.code, 'CHALLENGE_REQUIRED');
        assert.equal(result.reason.details.challengeScope, 'session');
        assert.equal(result.reason.details.pagePreserved, true);
      }
    }
    assert.equal(f.page.currentUrl, HOME);
    assert.equal(f.page.html, challengeHtml);
    assert.equal(f.page.navigations, 0);
    assert.equal(f.page.browserFetches, 0);
    assert.equal(f.page.routeInstalls, 0);
    assert.equal((await f.session.status()).activity.challengeBlocks, 3);
    assert.equal(f.session.cacheStats().entries, 0);
  } finally { await f.cleanup(); }
});

test('resuming another URL after verification fetches that URL instead of returning the solved homepage', async () => {
  const f = await fixture();
  const target = HOME + 'index.php?topic=22.0';
  try {
    f.page.html = challengeHtml;
    await f.session.openSession();
    await assert.rejects(f.session.read('/foro/index.php?topic=22.0', { fresh: true }), { code: 'CHALLENGE_REQUIRED' });
    f.page.html = readableHtml;
    f.page.report(200);
    f.page.fetchResult = { ok: true, url: target, status: 200, html: '<title>Topic 22</title>', encoding: 'utf-8', fetchedAt: new Date().toISOString(), cloudflareChallenge: false };
    const result = await f.session.read('/foro/index.php?topic=22.0', { fresh: true });
    assert.equal(result.sourceUrl, target);
    assert.equal(result.html, '<title>Topic 22</title>');
    assert.equal(result.transport, 'browser_fetch');
    assert.equal(f.page.navigations, 0);
    assert.equal(f.page.routeInstalls, 0);
  } finally { await f.cleanup(); }
});

test('attachment prefers an already readable forum tab to a stale challenge and ignores unrelated tabs', async () => {
  const f = await fixture({}, 'cdp');
  try {
    f.page.html = challengeHtml;
    const unrelated = new FakePage(); unrelated.currentUrl = 'https://example.test/private';
    const ready = new FakePage(); ready.currentUrl = HOME + 'index.php?board=205.0';
    f.pages.push(unrelated, ready);
    const status = await f.session.openSession();
    assert.equal(status.state, 'ready');
    assert.equal(status.url, ready.currentUrl);
    assert.equal(unrelated.contentReads, 0);
    assert.equal(f.page.navigations + ready.navigations, 0);
    assert.equal(f.page.listenerCount('response'), 0);
    assert.equal(ready.listenerCount('response'), 1);
    assert.equal(f.metrics.connections, 1);
  } finally { await f.cleanup(); }
});

test('forum tab selection is bounded and never opens a replacement for an existing challenge', async () => {
  const f = await fixture({}, 'cdp');
  try {
    f.page.html = challengeHtml;
    for (let i = 0; i < 8; i++) { const page = new FakePage(); page.html = challengeHtml; f.pages.push(page); }
    f.pages[8]!.html = readableHtml;
    assert.equal((await f.session.openSession()).state, 'challenge');
    assert.equal(f.pages[8]!.contentReads, 0);
    assert.equal(f.pages.length, 9);
    assert.equal(f.page.navigations, 0);
  } finally { await f.cleanup(); }
});

test('tab selection skips a readable-looking upstream error when navigation timing reports its failure', async () => {
  const f = await fixture({}, 'cdp');
  try {
    f.page.performanceStatus = 503;
    const ready = new FakePage(); ready.performanceStatus = 200;
    f.pages.push(ready);
    const status = await f.session.openSession();
    assert.equal(status.state, 'ready');
    assert.equal(status.httpStatus, 200);
    assert.equal(f.page.listenerCount('response'), 0);
    assert.equal(ready.listenerCount('response'), 1);
  } finally { await f.cleanup(); }
});

test('unresponsive optional metadata cannot hold a successful read or shutdown indefinitely', { timeout: 3000 }, async () => {
  const f = await fixture({}, 'cdp');
  const target = HOME + 'index.php?topic=32.0';
  let release = () => {};
  try {
    await f.session.openSession();
    f.page.report(200);
    f.page.metadataGate = new Promise<void>(resolve => { release = resolve; });
    f.page.fetchResult = { ok: true, url: target, status: 200, html: '<title>Topic 32</title>', encoding: 'utf-8', fetchedAt: new Date().toISOString(), cloudflareChallenge: false };
    const result = await f.session.read('/foro/index.php?topic=32.0', { fresh: true });
    assert.equal(result.transport, 'browser_fetch');
    assert.equal(result.httpStatus, 200);
    assert.equal((await f.session.read('/foro/index.php?topic=32.0')).cacheHit, true);
    await f.session.close();
    assert.equal(f.metrics.disconnects, 1);
  } finally { release(); await f.cleanup(); }
});

test('navigation interception exists only for MCP goto and is removed on success and failure', async () => {
  const f = await fixture({ browserFetch: false });
  try {
    await f.session.openSession();
    assert.equal(f.page.routeHandler, undefined);
    f.page.onGoto = async () => { assert.equal(typeof f.page.routeHandler, 'function'); };
    await f.session.read('/foro/index.php?topic=23.0', { fresh: true });
    assert.equal(f.page.routeHandler, undefined);
    f.page.onGoto = async () => { assert.equal(typeof f.page.routeHandler, 'function'); throw new Error('Synthetic navigation failure'); };
    await assert.rejects(f.session.read('/foro/index.php?topic=24.0', { fresh: true }), { code: 'NAVIGATION_FAILED' });
    assert.equal(f.page.routeHandler, undefined);
    assert.equal((await f.session.status()).navigationInterception, 'mcp_navigation_only');
  } finally { await f.cleanup(); }
});

test('a navigation challenge removes interception and remains protected from the next different tool', async () => {
  const f = await fixture({ browserFetch: false });
  try {
    await f.session.openSession();
    f.page.onGoto = async () => { f.page.html = challengeHtml; f.page.status = 403; };
    await assert.rejects(f.session.read('/foro/index.php?topic=25.0', { fresh: true }), { code: 'CHALLENGE_REQUIRED' });
    assert.equal(f.page.routeHandler, undefined);
    await assert.rejects(f.session.read('/foro/index.php?topic=26.0', { fresh: true }), { code: 'CHALLENGE_REQUIRED' });
    assert.equal(f.page.navigations, 1);
    assert.equal(f.page.currentUrl, HOME + 'index.php?topic=25.0');
    assert.equal(f.page.routeInstalls, 1);
  } finally { await f.cleanup(); }
});

test('a resolved challenge navigation cannot overwrite the newer successful document response', async () => {
  const f = await fixture({ browserFetch: false });
  try {
    await f.session.openSession();
    f.page.onGoto = async () => { f.page.html = challengeHtml; f.page.status = 403; };
    f.page.afterGotoResponse = async () => { f.page.html = readableHtml; f.page.report(200); };
    const result = await f.session.read('/foro/index.php?topic=31.0', { fresh: true });
    assert.equal(result.httpStatus, 200);
    assert.equal(result.httpStatusSource, 'navigation_response');
    assert.equal((await f.session.status()).state, 'ready');
    assert.equal(f.page.routeHandler, undefined);
  } finally { await f.cleanup(); }
});

test('the temporary guard still blocks foreign and account-action redirects before following them', async () => {
  const f = await fixture({ browserFetch: false });
  try {
    await f.session.openSession();
    for (const target of ['https://example.test/foro/', HOME + 'index.php?action=logout']) {
      let aborted = false;
      f.page.onGoto = async () => {
        await f.page.routeHandler!({
          request: () => ({ isNavigationRequest: () => true, frame: () => f.page, redirectedFrom: () => null, url: () => target, method: () => 'GET' }),
          abort: async () => { aborted = true; },
          continue: async () => { assert.fail('Unsafe redirect must be aborted'); },
        });
        throw new Error('Synthetic redirect blocked');
      };
      await assert.rejects(f.session.read('/foro/index.php?topic=27.0', { fresh: true }), { code: 'UNSAFE_REDIRECT' });
      assert.equal(aborted, true);
      assert.equal(f.page.routeHandler, undefined);
    }
  } finally { await f.cleanup(); }
});

test('a new MCP process restores Retry-After for the same running browser before another request', async () => {
  const f = await fixture({}, 'cdp');
  const target = HOME + 'index.php?topic=28.0';
  let resumed: BrowserSession | undefined;
  try {
    await f.session.openSession();
    f.page.report(200);
    f.page.fetchResult = { ok: true, url: target, status: 429, html: '<title>Rate limit</title>', encoding: 'utf-8', fetchedAt: new Date().toISOString(), cloudflareChallenge: false, retryAfter: '120' };
    await assert.rejects(f.session.read('/foro/index.php?topic=28.0', { fresh: true }), { code: 'RATE_LIMITED' });
    await f.session.close();
    resumed = f.createSession();
    const state = await resumed.openSession();
    assert.equal(state.state, 'ready');
    assert.equal(state.checkpointRestored, true);
    assert.ok(state.retryAfterMs > 100_000);
    await assert.rejects(resumed.read('/foro/index.php?topic=29.0', { fresh: true }), { code: 'RATE_LIMITED' });
    assert.equal(f.page.browserFetches, 1);
    assert.equal(f.page.navigations, 0);
    const checkpoint = await readFile(path.join(f.directory, 'session-checkpoint.json'), 'utf8');
    assert.equal(checkpoint.includes('ws://'), false);
    assert.equal(checkpoint.includes('<title>'), false);
    assert.equal(checkpoint.includes(f.profile.replaceAll('\\', '\\\\')), false);
  } finally { await resumed?.close(); await f.cleanup(); }
});

test('matching document identity restores explicit challenge evidence after MCP reconnects', async () => {
  const f = await fixture({}, 'cdp');
  let resumed: BrowserSession | undefined;
  try {
    await f.session.openSession();
    f.page.report(403, { 'cf-mitigated': 'challenge' });
    assert.equal((await f.session.openSession()).state, 'challenge');
    await f.session.close();
    resumed = f.createSession();
    const state = await resumed.openSession();
    assert.equal(state.state, 'challenge');
    assert.equal(state.httpStatus, 403);
    assert.equal(state.httpStatusSource, 'navigation_response');
    assert.equal(state.checkpointRestored, true);
    await assert.rejects(resumed.read('/foro/index.php?topic=30.0', { fresh: true }), { code: 'CHALLENGE_REQUIRED' });
    assert.equal(f.page.navigations, 0);
    assert.equal(f.page.browserFetches, 0);
  } finally { await resumed?.close(); await f.cleanup(); }
});

test('a manually reloaded document cannot inherit an older challenge status at the same URL', async () => {
  const f = await fixture({}, 'cdp');
  let resumed: BrowserSession | undefined;
  try {
    await f.session.openSession();
    f.page.report(403, { 'cf-mitigated': 'challenge' });
    await f.session.openSession();
    await f.session.close();
    f.page.timeOrigin += 100;
    resumed = f.createSession();
    const state = await resumed.openSession();
    assert.equal(state.state, 'ready');
    assert.equal(state.httpStatus, null);
    assert.equal(state.checkpointRestored, true, 'pacing may restore while stale document evidence is discarded');
    assert.equal(f.page.navigations, 0);
  } finally { await resumed?.close(); await f.cleanup(); }
});

test('a checkpoint from another browser cannot inject old challenge or cooldown state', async () => {
  const f = await fixture({}, 'cdp');
  try {
    await writeSessionCheckpoint(f.directory, { version: 1, browserId: createHash('sha256').update('different-browser').digest('hex'), url: HOME, timeOrigin: f.page.timeOrigin, httpStatus: 403, httpStatusSource: 'navigation_response', cloudflareChallenge: true, lastStarted: Date.now(), cooldownUntil: Date.now() + 120_000, pendingChallenge: HOME });
    const state = await f.session.openSession();
    assert.equal(state.state, 'ready');
    assert.equal(state.checkpointRestored, false);
    assert.equal(state.retryAfterMs, 0);
  } finally { await f.cleanup(); }
});

test('headless mismatch detaches without terminating the already running dedicated browser', async () => {
  const f = await fixture({ headless: false });
  try {
    f.page.headless = true;
    await assert.rejects(f.session.openSession(), { code: 'BROWSER_MODE_MISMATCH' });
    assert.equal(f.metrics.closes, 0);
    assert.equal(f.metrics.launches, 0);
    await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

test('authentication evidence ignores login/logout links copied into untrusted forum posts', async () => {
  const f = await fixture();
  try {
    f.page.html = '<title>Underc0de</title><div class="post"><a href="/foro/index.php?action=logout">Logout</a></div>';
    assert.equal((await f.session.openSession()).authenticated, null);
    f.page.html = '<title>Underc0de</title><header><a href="/foro/index.php?action=logout">Logout</a></header><div class="post">Content</div>';
    const status = await f.session.status();
    assert.equal(status.authenticated, true);
    assert.equal(status.authenticationEvidence, 'logout_control');
    assert.equal(status.httpStatus, null, 'a reconnect must not invent a successful HTTP status');
    assert.equal(status.httpStatusSource, 'unknown');
  } finally { await f.cleanup(); }
});

test('pending browser reads are bounded and a full queue does not poison later work', async () => {
  const f = await fixture();
  let release!: () => void;
  f.page.gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const reads = Array.from({ length: 32 }, () => f.session.read('/foro/'));
    await assert.rejects(f.session.read('/foro/'), { code: 'CLIENT_BUSY' });
    release();
    await Promise.all(reads);
    assert.equal((await f.session.status()).pendingReads, 0);
    assert.equal((await f.session.read('/foro/')).cacheHit, true);
  } finally { release(); await f.cleanup(); }
});

test('browser cache is memory-bounded, returns copies and clears without touching the profile', async () => {
  const f = await fixture({ maxCacheEntries: 2 });
  try {
    const first = await f.session.read('/foro/');
    first.html = 'mutated';
    assert.equal((await f.session.read('/foro/')).html, readableHtml);
    await f.session.read('/foro/index.php?topic=1.0');
    await f.session.read('/foro/index.php?topic=2.0');
    const status = await f.session.status();
    assert.equal(status.cacheEntries, 2);
    assert.ok(status.cacheBytes > 0 && status.cacheBytes < 32 * 1024 * 1024);
    assert.equal(f.session.clearCache().cacheBytes, 0);
    assert.equal((await f.session.status()).cacheEntries, 0);
    assert.equal((await stat(path.join(f.directory, 'chrome-profile'))).isDirectory(), true);
  } finally { await f.cleanup(); }
});

test('rendered document byte cap and upstream cooldown fail explicitly', async () => {
  const f = await fixture({ maxResponseBytes: 100 });
  try {
    await assert.rejects(f.session.read('/foro/'), { code: 'RESPONSE_TOO_LARGE' });
    f.config.maxResponseBytes = 65536;
    f.page.status = 429;
    await assert.rejects(f.session.read('/foro/', { fresh: true }), { code: 'RATE_LIMITED' });
    const navigations = f.page.navigations;
    await assert.rejects(f.session.read('/foro/index.php?topic=1.0', { fresh: true }), { code: 'RATE_LIMITED' });
    assert.equal(f.page.navigations, navigations);
  } finally { await f.cleanup(); }
});

test('explicit close shuts only its dedicated browser and retains its profile', async () => {
  const f = await fixture();
  try {
    await f.session.openSession();
    assert.deepEqual(await f.session.closeSession(), { closed: true, detached: true, profileRetained: true });
    assert.equal(f.metrics.closes, 1);
    assert.equal((await f.session.status()).state, 'not_started');
    assert.equal((await stat(path.join(f.directory, 'chrome-profile'))).isDirectory(), true);
    await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

for (const attachment of ['profile', 'cdp'] as const) {
  test(`explicit ${attachment} attachment never launches or closes the personal browser, even when keep-alive is false`, async () => {
    const f = await fixture({ keepBrowserAlive: false }, attachment);
    try {
      const originalPortFile = attachment === 'profile' ? await readFile(path.join(f.profile, 'DevToolsActivePort'), 'utf8') : null;
      const status = await f.session.openSession();
      assert.equal(status.browserOwnership, 'attached');
      assert.equal(status.keepBrowserAlive, true, 'effective attached ownership overrides process cleanup preferences');
      assert.equal(f.metrics.launches, 0);
      assert.deepEqual(await f.session.closeSession(), { closed: false, detached: true, profileRetained: true });
      assert.equal(f.metrics.closes, 0);
      assert.equal(f.metrics.disconnects, 1);
      await f.session.openSession();
      await f.session.close();
      assert.equal(f.metrics.closes, 0);
      assert.equal(f.metrics.launches, 0);
      if (attachment === 'profile') assert.equal(await readFile(path.join(f.profile, 'DevToolsActivePort'), 'utf8'), originalPortFile);
      else await assert.rejects(stat(path.join(f.directory, 'chrome-profile')), { code: 'ENOENT' });
      await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
    } finally { await f.cleanup(); }
  });
}

test('an unattainable explicit profile fails without starting a replacement or modifying that profile', async () => {
  const f = await fixture({ keepBrowserAlive: false }, 'profile');
  try {
    await unlink(path.join(f.profile, 'DevToolsActivePort'));
    await assert.rejects(f.session.openSession(), { code: 'BROWSER_NOT_ATTACHABLE' });
    assert.equal(f.metrics.launches, 0);
    assert.equal(f.metrics.connections, 0);
    assert.equal(f.metrics.closes, 0);
    assert.equal((await stat(f.profile)).isDirectory(), true);
    await assert.rejects(stat(path.join(f.profile, 'DevToolsActivePort')), { code: 'ENOENT' });
    await assert.rejects(stat(path.join(f.directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

test('same-origin browser fetch returns separate evidence without navigating or replacing current DOM status', async () => {
  const f = await fixture();
  const target = HOME + 'index.php?topic=5.0';
  try {
    await f.session.openSession();
    f.page.report(200);
    f.page.fetchResult = { ok: true, url: target, status: 206, html: '<title>Fetched topic</title>', encoding: 'utf-8', fetchedAt: new Date().toISOString(), cloudflareChallenge: false };
    const result = await f.session.read('/foro/index.php?topic=5.0', { fresh: true });
    assert.equal(result.transport, 'browser_fetch');
    assert.equal(result.httpStatus, 206);
    assert.equal(result.httpStatusSource, 'browser_fetch_response');
    assert.equal(f.page.currentUrl, HOME);
    assert.equal(f.page.html, readableHtml);
    assert.equal(f.page.navigations, 0);
    assert.equal(f.page.browserFetches, 1);
    const status = await f.session.status();
    assert.equal(status.httpStatus, 200);
    assert.equal(status.httpStatusSource, 'navigation_response');
    assert.equal(status.state, 'ready');
  } finally { await f.cleanup(); }
});

test('a fetched challenge falls back to normal navigation rather than marking unrelated DOM challenged', async () => {
  const f = await fixture();
  const target = HOME + 'index.php?topic=6.0';
  try {
    await f.session.openSession();
    f.page.report(200);
    f.page.fetchResult = { ok: true, url: target, status: 403, html: challengeHtml, encoding: 'utf-8', fetchedAt: new Date().toISOString(), cloudflareChallenge: true };
    const result = await f.session.read('/foro/index.php?topic=6.0', { fresh: true });
    assert.equal(result.transport, 'browser_navigation');
    assert.equal(f.page.navigations, 1);
    assert.equal(f.page.browserFetches, 1);
    assert.equal((await f.session.status()).state, 'ready');
  } finally { await f.cleanup(); }
});

test('fetch rate limits share cooldown while retaining original DOM response evidence', async () => {
  const f = await fixture();
  const target = HOME + 'index.php?topic=7.0';
  try {
    await f.session.openSession();
    f.page.report(200);
    f.page.fetchResult = { ok: true, url: target, status: 429, html: '<title>Rate limit</title>', encoding: 'utf-8', fetchedAt: new Date().toISOString(), cloudflareChallenge: false, retryAfter: '120' };
    await assert.rejects(f.session.read('/foro/index.php?topic=7.0', { fresh: true }), { code: 'RATE_LIMITED' });
    const status = await f.session.status();
    assert.equal(status.httpStatus, 200);
    assert.ok(status.retryAfterMs > 100_000);
    assert.equal(status.state, 'ready');
    await assert.rejects(f.session.read('/foro/index.php?topic=8.0', { fresh: true }), { code: 'RATE_LIMITED' });
    assert.equal(f.page.browserFetches, 1);
    assert.equal(f.page.navigations, 0);
  } finally { await f.cleanup(); }
});

test('fetch size and timeout errors do not duplicate the request through a navigation fallback', async () => {
  const f = await fixture();
  try {
    await f.session.openSession();
    for (const [reason, code] of [['too_large', 'RESPONSE_TOO_LARGE'], ['timeout', 'TIMEOUT'], ['invalid_encoding', 'INVALID_ENCODING']] as const) {
      f.page.fetchResult = { ok: false, reason };
      await assert.rejects(f.session.read('/foro/index.php?topic=9.0', { fresh: true }), { code });
    }
    assert.equal(f.page.navigations, 0);
    f.config.browserFetch = false;
    assert.equal((await f.session.read('/foro/index.php?topic=9.0', { fresh: true })).transport, 'browser_navigation');
    assert.equal(f.page.navigations, 1);
  } finally { await f.cleanup(); }
});
