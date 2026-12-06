import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { BrowserSession, browserAccess, browserEndpoint, browserNavigationAllowed, browserRetryAfter } from '../src/browser.js';
import { loadConfig, type Config } from '../src/config.js';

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
  routeHandler?: (route: unknown) => Promise<void>;
  url() { return this.currentUrl; }
  isClosed() { return false; }
  setDefaultTimeout() { if (this.throwOnSetup) throw new Error('fixture setup error'); }
  async content() { await this.gate; return this.html; }
  async evaluate() { return Date.now(); }
  mainFrame() { return this; }
  async route(_pattern: string, callback: (route: unknown) => Promise<void>) { this.routeHandler = callback; }
  async unroute() { this.routeHandler = undefined; }
  response(headers: Record<string, string> = {}) {
    return { request: () => ({ isNavigationRequest: () => true }), frame: () => this, status: () => this.status, headers: () => ({ 'content-type': 'text/html; charset=utf-8', ...headers }), url: () => this.currentUrl, ok: () => this.status >= 200 && this.status < 300 };
  }
  report(status: number, headers: Record<string, string> = {}) { this.status = status; this.emit('response', this.response(headers)); }
  async goto(url: string) { this.currentUrl = url; this.navigations++; const response = this.response(); this.emit('response', response); return response; }
}

async function fixture(overrides: Partial<Config> = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-browser-test-'));
  const config: Config = { ...loadConfig({ UNDERC0DE_DATA_DIR: directory }), requestIntervalMs: 0, challengeWaitMs: 0, ...overrides };
  const profile = path.join(directory, 'chrome-profile');
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'DevToolsActivePort'), '1024\n/devtools/browser/fixture-endpoint\n');
  const page = new FakePage();
  const metrics = { connections: 0, disconnects: 0, closes: 0, launches: 0 };
  const emitter = new EventEmitter();
  let connected = false;
  const browser = Object.assign(emitter, {
    isConnected: () => connected,
    contexts: () => [{ pages: () => [page as unknown as Page], newPage: async () => { throw new Error('unexpected new page'); } }],
    newBrowserCDPSession: async () => ({ send: async (command: string) => { if (command === 'Browser.close') { metrics.closes++; connected = false; } return { userAgent: page.headless ? 'HeadlessChrome/fixture' : 'Chrome/fixture' }; }, detach: async () => {} }),
    close: async () => { metrics.disconnects++; connected = false; },
  }) as unknown as Browser;
  const session = new BrowserSession(config, {
    connect: async endpoint => { assert.equal(endpoint, 'ws://127.0.0.1:1024/devtools/browser/fixture-endpoint'); metrics.connections++; connected = true; return browser; },
    launch: () => { metrics.launches++; throw new Error('No real browser may be launched by an offline test'); },
    locateExecutable: () => 'fixture-browser',
  });
  return { directory, config, page, metrics, session, cleanup: async () => { await session.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('browser configuration validates explicit modes and keeps engine profiles separate', () => {
  const config = loadConfig({});
  assert.equal(config.transport, 'auto');
  assert.equal(config.browserEngine, 'chromium');
  assert.equal(config.headless, true);
  assert.equal(config.keepBrowserAlive, true);
  assert.equal(path.isAbsolute(config.dataDir), true);
  assert.equal(loadConfig({ UNDERC0DE_BROWSER_ENGINE: 'camoufox' }).keepBrowserAlive, false);
  for (const env of [
    { UNDERC0DE_TRANSPORT: 'proxy' }, { UNDERC0DE_HEADLESS: 'yes' }, { UNDERC0DE_KEEP_BROWSER_ALIVE: '1' },
    { UNDERC0DE_BROWSER_ENGINE: 'stealth' }, { UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_KEEP_BROWSER_ALIVE: 'true' },
    { UNDERC0DE_DATA_DIR: 'relative-profile' }, { UNDERC0DE_CHROME_PATH: 'chrome' }, { UNDERC0DE_DATA_DIR: path.parse(config.dataDir).root },
    { UNDERC0DE_CHALLENGE_WAIT_MS: '999999' }, { UNDERC0DE_CAMOUFOX_EXECUTABLE: 'relative-executable' },
  ]) assert.throws(() => loadConfig(env), { code: 'INVALID_CONFIG' });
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
