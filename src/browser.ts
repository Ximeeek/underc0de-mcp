import { CancellableReads, checkCancelled, interruptible, pause, TOOL_DEADLINE_MS } from './cancellation.js';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type BrowserContext, type Page, type Response as BrowserResponse, type Route } from 'playwright-core';
import { load } from 'cheerio';
import { findChrome, validateCdpEndpoint, type Config } from './config.js';
import { launchCamoufox } from './camoufox.js';
import { ForumError } from './errors.js';
import { publicReadUrl, type HttpResult } from './http.js';
import { readInBrowser } from './browser-read.js';
import { readSessionCheckpoint, writeSessionCheckpoint } from './session-checkpoint.js';

const HOME = 'https://underc0de.org/foro/';
const ORIGIN = 'https://underc0de.org';
const MAX_PENDING = 32;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TAB_CANDIDATES = 8;
const METADATA_TIMEOUT_MS = 500;
type Access = 'ready' | 'challenge' | 'login_required' | 'rate_limited' | 'unavailable';
type StatusSource = 'navigation_response' | 'performance_navigation' | 'browser_fetch_response' | 'unknown';
export type BrowserResult = HttpResult & { transport: 'browser_navigation' | 'existing_document' | 'browser_fetch'; httpStatus: number | null; httpStatusSource: StatusSource };
export type SessionStatus = {
  state: 'not_started' | Access;
  authenticated: boolean | null;
  authenticationEvidence: 'logout_control' | 'guest_login_control' | 'unknown';
  headless: boolean;
  browserOwnership: 'managed' | 'attached';
  browserEngine: Config['browserEngine'];
  reusedBrowser: boolean;
  persistentProfile: true;
  profileDataExcludedFromResults: true;
  keepBrowserAlive: boolean;
  url?: string;
  fetchedAt?: string;
  guidance?: string;
  retryAfterMs: number;
  pendingReads: number;
  cacheEntries: number;
  cacheBytes: number;
  httpStatus: number | null;
  httpStatusSource: StatusSource;
  activity: { navigations: number; browserFetches: number; reusedDocuments: number; cacheHits: number; challengeBlocks: number };
  challengeScope: 'session';
  navigationInterception: 'mcp_navigation_only';
  checkpointRestored: boolean;
};
type Snapshot = BrowserResult & { access: Access };
type Cached = { result: BrowserResult; expiresAt: number; bytes: number };
export type BrowserDependencies = {
  connect?: (endpoint: string) => Promise<Browser>;
  launch?: (executable: string, args: string[], options: SpawnOptions) => ChildProcess;
  locateExecutable?: () => string;
  fetch?: typeof fetch;
};

/** Normal Chrome only: no challenge solver, fingerprint patch or cookie export. */
export function browserAccess(html: string, status: number, challengeHeader = false): Access {
  if (status === 429) return 'rate_limited';
  const $ = load(html);
  const title = $('title').text().replace(/\s+/g, ' ').trim();
  const challengeTemplate = $('form#challenge-form').length > 0 || /^(?:Just a moment|Attention Required!|Access denied)/i.test(title) && /cloudflare|challenge-platform|cf-chl/i.test(html);
  if (challengeHeader || challengeTemplate) return 'challenge';
  if (status === 401 || /^(?:Iniciar sesi[oó]n|Ingresar|Login|Log in)(?:\s*[-|:]\s*Underc0de)?$/i.test(title)) return 'login_required';
  if ((status !== 0 && status < 200) || status >= 400 || !html.trim()) return 'unavailable';
  // Ready means a readable HTTP document, not parser acceptance or account authentication.
  return 'ready';
}

export function browserEndpoint(text: string): string | null {
  const [portText, endpoint, ...extra] = text.trim().split(/\r?\n/);
  if (extra.length || !/^\d{1,5}$/.test(portText ?? '')) return null;
  const port = Number(portText);
  if (port < 1 || port > 65535 || !/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(endpoint ?? '')) return null;
  return `ws://127.0.0.1:${port}${endpoint}`;
}

/** Resolve explicit HTTP CDP discovery without trusting its advertised remote address. */
export async function resolveCdpEndpoint(input: string, timeoutMs: number, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string> {
  const endpoint = validateCdpEndpoint(input);
  if (endpoint.transport === 'ws') return input;
  const controller = new AbortController();
  const cancel = () => { controller.abort(signal?.reason); void reader?.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  checkCancelled(signal);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const failure = () => new ForumError('BROWSER_NOT_ATTACHABLE', 'The explicit loopback debugging endpoint did not provide a bounded same-port local browser websocket. Start the selected browser with loopback remote debugging and retry.');
  const operation = (async () => {
    const response = await fetchImpl(input.replace(/\/$/, '') + '/json/version', { method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal, headers: { Accept: 'application/json' } });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); checkCancelled(signal); throw failure(); }
    const declared = Number(response.headers.get('content-length'));
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '') || !response.body || Number.isFinite(declared) && declared > 65_536) { void response.body?.cancel().catch(() => {}); throw failure(); }
    reader = response.body.getReader();
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const part = await reader.read();
      if (controller.signal.aborted) throw failure();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 65_536) { void reader.cancel().catch(() => {}); throw failure(); }
      chunks.push(part.value);
    }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    const discovery = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as { webSocketDebuggerUrl?: unknown };
    if (typeof discovery.webSocketDebuggerUrl !== 'string') throw failure();
    const advertised = validateCdpEndpoint(discovery.webSocketDebuggerUrl);
    if (advertised.transport !== 'ws' || advertised.port !== endpoint.port) throw failure();
    return discovery.webSocketDebuggerUrl;
  })();
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); void reader?.cancel().catch(() => {}); reject(failure()); }, Math.min(Math.max(1, timeoutMs), 5000));
  });
  try { return await interruptible(Promise.race([operation, timeout]), signal); }
  catch { checkCancelled(signal); throw failure(); }
  finally { signal?.removeEventListener('abort', cancel); if (timer) clearTimeout(timer); try { reader?.releaseLock(); } catch { /* A cancelled read may still be completing. */ } }
}

export function browserRetryAfter(header: string | undefined, now = Date.now()): number {
  if (!header?.trim()) return 60_000;
  const trimmed = header.trim();
  const milliseconds = /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - now;
  return Number.isFinite(milliseconds) ? Math.max(0, Math.min(milliseconds, MAX_COOLDOWN_MS)) : 60_000;
}

/** Challenge navigation remains in Chrome; it is never exposed as a tool read URL. */
export function browserNavigationAllowed(input: string, method = 'GET'): boolean {
  try {
    const url = new URL(input);
    if (url.origin !== ORIGIN || url.username || url.password || /[\x00-\x20\x7f\\]/.test(input)) return false;
    if (/^\/cdn-cgi\/challenge-platform\/[a-zA-Z0-9_./-]+$/.test(url.pathname)) return ['GET', 'POST'].includes(method);
    if (method !== 'GET') return false;
    normalizedDocumentUrl(url);
    return true;
  } catch { return false; }
}

/** Normal verification may add ephemeral parameters; they never become citations. */
function normalizedDocumentUrl(url: URL): URL {
  if (url.href.length > 16384) throw new ForumError('INVALID_URL', 'The browser document URL exceeds its bounded size.');
  const kept = url.search.slice(1).split(/[;&]/).filter(part => {
    if (!part) return false;
    const key = decodeURIComponent(part.split('=', 1)[0]!.replace(/\+/g, ' '));
    return !/^__cf_chl_[a-z0-9_]+$/i.test(key);
  });
  return publicReadUrl(url.pathname + (kept.length ? '?' + kept.join('&') : '') + url.hash, true);
}

export function safeDocumentUrl(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (url.origin !== ORIGIN || url.username || url.password) return;
    return normalizedDocumentUrl(url).href;
  } catch { return; }
}

/** Persistent dedicated profile, bounded serialized reads and in-memory content cache. */
export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private child?: ChildProcess;
  private lockToken?: string;
  private pending = 0;
  private reads = new CancellableReads<unknown>(MAX_PENDING, true, 'TIMEOUT', true);
  private closing = false;
  private reused = false;
  private actualHeadless: boolean;
  private lastStatus = 0;
  private lastStatusSource: StatusSource = 'unknown';
  private lastChallenge = false;
  private lastFetchedAt?: string;
  private lastResponseUrl?: string;
  private requestedUrl?: string;
  private pendingChallenge?: string;
  private lastStarted = 0;
  private cooldownUntil = 0;
  private blockedNavigation = false;
  private navigationGeneration = 0;
  private cache = new Map<string, Cached>();
  private cacheBytes = 0;
  private cacheGeneration = 0;
  private navigationListener?: (response: BrowserResponse) => void;
  private downloadListener?: (download: import('playwright-core').Download) => void;
  private routeListener?: (route: Route) => Promise<void>;
  private disconnectedListener?: () => void;
  private activity = { navigations: 0, browserFetches: 0, reusedDocuments: 0, cacheHits: 0, challengeBlocks: 0 };
  private browserId?: string;
  private checkpointRestored = false;
  private lastCheckpointState?: string;

  constructor(readonly config: Config, private readonly dependencies: BrowserDependencies = {}) { this.actualHeadless = config.headless; }

  private get attached(): boolean { return !!(this.config.attachProfileDir || this.config.cdpEndpoint); }
  private get profile(): string { return this.config.attachProfileDir ?? path.join(this.config.dataDir, this.config.browserEngine === 'camoufox' ? 'camoufox-profile' : 'chrome-profile'); }
  private get lockFile(): string { return path.join(this.config.dataDir, 'session.lock'); }

  private async lock(): Promise<void> {
    if (this.lockToken) return;
    await mkdir(this.config.dataDir, { recursive: true, mode: 0o700 });
    if (!this.attached) await mkdir(this.profile, { recursive: true, mode: 0o700 });
    for (const directory of [this.config.dataDir, ...(!this.config.cdpEndpoint ? [this.profile] : [])]) {
      const info = await lstat(directory).catch(() => undefined);
      if (!info && this.config.attachProfileDir && directory === this.profile) throw new ForumError('BROWSER_NOT_ATTACHABLE', 'The explicitly selected browser profile is unavailable. Start that browser with a loopback debugging endpoint before attaching.');
      if (!info) throw new ForumError('PROFILE_UNAVAILABLE', 'The configured local browser data directory is unavailable.');
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ForumError('UNSAFE_PROFILE_DIRECTORY', 'The dedicated browser data and profile directories must be real local directories, not symbolic links.');
    }
    const token = randomUUID();
    try { await writeFile(this.lockFile, JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ForumError('SESSION_BUSY', 'Another process or a stale lock owns the dedicated profile. Stop other MCP instances before removing a stale session.lock from UNDERC0DE_DATA_DIR. A lock is never removed automatically.');
      throw new ForumError('PROFILE_UNAVAILABLE', 'The dedicated browser profile could not be locked. Check its directory permissions.');
    }
    this.lockToken = token;
    await chmod(this.config.dataDir, 0o700).catch(() => {});
  }

  private async unlock(): Promise<void> {
    const token = this.lockToken;
    this.lockToken = undefined;
    if (!token) return;
    try {
      const info = await lstat(this.lockFile);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return;
      const owner = JSON.parse(await readFile(this.lockFile, 'utf8')) as { token?: unknown };
      if (owner.token === token) await unlink(this.lockFile);
    } catch { /* Never delete a lock whose ownership cannot be verified. */ }
  }

  private async connect(signal?: AbortSignal): Promise<Browser | undefined> {
    try {
      checkCancelled(signal);
      if (this.config.cdpEndpoint) {
        const endpoint = await resolveCdpEndpoint(this.config.cdpEndpoint, this.config.browserStartTimeoutMs, this.dependencies.fetch, signal);
        const browser = await interruptible((this.dependencies.connect ? this.dependencies.connect(endpoint) : chromium.connectOverCDP(endpoint, { timeout: 1500 })).then(async browser => { if (signal?.aborted) { await browser.close(); checkCancelled(signal); } return browser; }), signal);
        this.browserId = createHash('sha256').update(endpoint).digest('hex');
        return browser;
      }
      const file = path.join(this.profile, 'DevToolsActivePort');
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return;
      const endpoint = browserEndpoint(await readFile(file, 'utf8'));
      if (!endpoint) return;
      const browser = await interruptible((this.dependencies.connect ? this.dependencies.connect(endpoint) : chromium.connectOverCDP(endpoint, { timeout: 1500 })).then(async browser => { if (signal?.aborted) { await browser.close(); checkCancelled(signal); } return browser; }), signal);
      this.browserId = createHash('sha256').update(endpoint).digest('hex');
      return browser;
    } catch { checkCancelled(signal); return; }
  }

  private async start(signal?: AbortSignal): Promise<Page> {
    checkCancelled(signal);
    if (this.closing) throw new ForumError('SESSION_CLOSED', 'The browser session is shutting down.');
    const reuseContext = !!this.context && (this.browser?.isConnected() ?? this.config.browserEngine === 'camoufox');
    if (reuseContext && this.page && !this.page.isClosed()) return this.page;
    if (reuseContext) {
      await this.removeListeners();
      this.page = undefined;
      this.lastFetchedAt = undefined; this.lastResponseUrl = undefined; this.lastStatus = 0; this.lastStatusSource = 'unknown'; this.lastChallenge = false;
      this.pendingChallenge = undefined; this.requestedUrl = undefined;
      this.clearCache();
    } else if (this.browser || this.context || this.page) await this.detach(false);
    await this.lock();
    try {
      checkCancelled(signal);
      if (!reuseContext) {
      if (this.config.browserEngine === 'camoufox') {
        this.context = await launchCamoufox(this.config, signal);
        checkCancelled(signal);
        this.browser = this.context.browser() ?? undefined;
        this.actualHeadless = this.config.headless;
        this.reused = false;
      } else {
      this.browser = await this.connect(signal);
      this.reused = !!this.browser;
      if (!this.browser && this.attached) throw new ForumError('BROWSER_NOT_ATTACHABLE', 'The explicitly selected Chrome/Thorium attachment does not expose a working loopback browser debugging endpoint. Start that browser yourself with remote debugging enabled. It is never launched or modified automatically.');
      if (!this.browser) {
        checkCancelled(signal);
        const executable = this.dependencies.locateExecutable?.() ?? findChrome(this.config);
        await unlink(path.join(this.profile, 'DevToolsActivePort')).catch(() => {});
        const args = [`--user-data-dir=${this.profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check', ...(this.config.headless ? ['--headless=new'] : []), 'about:blank'];
        const launch = this.dependencies.launch ?? spawn;
        this.child = launch(executable, args, { stdio: 'ignore', detached: this.config.keepBrowserAlive, windowsHide: this.config.headless });
        let launchError: Error | undefined;
        this.child.once('error', error => { launchError = error; });
        const deadline = Date.now() + this.config.browserStartTimeoutMs;
        while (Date.now() < deadline && !this.closing) {
          if (launchError || this.child.exitCode !== null) throw new ForumError('BROWSER_START_FAILED', 'The installed browser exited before opening its local debugging endpoint.');
          this.browser = await this.connect(signal);
          if (this.browser) break;
          await pause(150, signal);
        }
      }
      if (!this.browser) throw new ForumError('BROWSER_START_FAILED', 'The dedicated browser did not expose its loopback debugging endpoint in time. Check the browser installation and whether its profile is already open.');
      this.context = this.browser.contexts()[0];
      if (!this.context) throw new ForumError('BROWSER_START_FAILED', 'The browser did not expose its dedicated persistent context.');
      // Report actual mode on reuse. A headless browser is not silently replaced with a visible one.
      try {
        const session = await interruptible(this.browser.newBrowserCDPSession().then(async session => { if (signal?.aborted) { await session.detach().catch(() => {}); checkCancelled(signal); } return session; }), signal);
        const version = await interruptible(session.send('Browser.getVersion'), signal, () => { void session.detach().catch(() => {}); });
        this.actualHeadless = /HeadlessChrome/i.test(version.userAgent);
        await session.detach();
      } catch { checkCancelled(signal); this.actualHeadless = this.config.headless; }
      if (!this.attached && !this.config.headless && this.actualHeadless) throw new ForumError('BROWSER_MODE_MISMATCH', 'The dedicated profile is already running headless. Close that dedicated session with close_session or the close-session command before starting visible auth.');
      }
      }
      if (!this.context) throw new ForumError('BROWSER_START_FAILED', 'The engine did not expose its dedicated browser context.');
      checkCancelled(signal);
      this.page = await this.selectPage(this.context, signal);
      checkCancelled(signal);
      const connectedPage = this.page;
      this.page.setDefaultTimeout(this.config.timeoutMs);
      this.navigationListener = response => {
        if (response.request().isNavigationRequest() && response.frame() === connectedPage.mainFrame()) {
          this.lastStatus = response.status();
          this.lastStatusSource = 'navigation_response';
          const headers = response.headers();
          this.lastChallenge = headers['cf-mitigated']?.toLowerCase() === 'challenge';
          this.lastFetchedAt = new Date().toISOString();
          this.lastResponseUrl = safeDocumentUrl(response.url());
          if (response.status() === 429 || (response.status() === 503 && headers['retry-after'])) this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + browserRetryAfter(headers['retry-after']));
        }
      };
      this.page.on('response', this.navigationListener);
      this.downloadListener = download => { void download.cancel().catch(() => {}); };
      this.page.on('download', this.downloadListener);
      // Playwright routing disables the tab's HTTP cache. Install the guard only
      // around our own navigation, never throughout an attached/manual session.
      this.disconnectedListener = () => { this.browser = undefined; this.context = undefined; this.page = undefined; this.lastFetchedAt = undefined; this.lastResponseUrl = undefined; this.lastStatus = 0; this.lastStatusSource = 'unknown'; this.lastChallenge = false; };
      this.browser?.on('disconnected', this.disconnectedListener);
      if (!reuseContext && this.reused) await this.restoreCheckpoint(this.page);
      return this.page;
    } catch (error) {
      await this.detach(!this.reused && (!!signal?.aborted || !this.config.keepBrowserAlive));
      await this.unlock();
      if (error instanceof ForumError) throw error;
      throw new ForumError('BROWSER_START_FAILED', 'The dedicated browser could not be initialized. Check the installation and profile permissions.');
    }
  }

  private async selectPage(context: BrowserContext, signal?: AbortSignal): Promise<Page> {
    const candidates = context.pages().filter(page => !page.isClosed() && safeDocumentUrl(page.url())).slice(0, MAX_TAB_CANDIDATES);
    for (const page of candidates) {
      try {
        const html = await this.observe(() => page.content(), METADATA_TIMEOUT_MS, signal);
        if (html === undefined || Buffer.byteLength(html, 'utf8') > this.config.maxResponseBytes) continue;
        const timing = await this.navigationTiming(page, signal);
        if (browserAccess(html, timing?.status ?? 0) === 'ready') return page;
      } catch { checkCancelled(signal); /* A changing tab does not prevent reuse of another tab. */ }
    }
    checkCancelled(signal);
    return candidates.find(page => !page.isClosed())
      ?? (!this.attached ? context.pages().find(page => !page.isClosed() && page.url() === 'about:blank') : undefined)
      ?? interruptible(context.newPage().then(async page => { if (signal?.aborted) { await page.close().catch(() => {}); checkCancelled(signal); } return page; }), signal);
  }

  private async observe<T>(operation: () => Promise<T>, timeoutMs = METADATA_TIMEOUT_MS, signal?: AbortSignal): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await interruptible(Promise.race([operation(), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), timeoutMs); })]), signal);
    } catch { checkCancelled(signal); return; }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }

  private async navigationTiming(page: Page, signal?: AbortSignal): Promise<{ origin: number; status: number } | undefined> {
    const timing = await this.observe(() => page.evaluate(() => ({ origin: performance.timeOrigin, status: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStatus ?? 0 })), METADATA_TIMEOUT_MS, signal);
    if (!timing || !Number.isFinite(timing.origin) || timing.origin <= 0 || timing.origin > Date.now()) return;
    return { origin: timing.origin, status: Number.isInteger(timing.status) && timing.status >= 100 && timing.status <= 599 ? timing.status : 0 };
  }

  private enqueue<T>(operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, key: string = randomUUID()): Promise<T> {
    if (this.closing) return Promise.reject(new ForumError('SESSION_CLOSED', 'The browser session is shutting down.'));
    this.pending++;
    const task = this.reads.get(key, signal, TOOL_DEADLINE_MS, async signal => {
      try { return await operation(signal); }
      finally { if (!signal.aborted) await this.saveCheckpoint(); }
    }) as Promise<T>;
    return task.finally(() => { this.pending--; });
  }

  private async restoreCheckpoint(page: Page): Promise<void> {
    if (!this.browserId) return;
    const saved = await readSessionCheckpoint(this.config.dataDir, this.browserId);
    if (!saved) return;
    this.lastStarted = Math.max(this.lastStarted, saved.lastStarted);
    this.cooldownUntil = Math.max(this.cooldownUntil, saved.cooldownUntil);
    this.checkpointRestored = true;
    // Pacing is browser-wide, but HTTP/challenge evidence belongs to one document.
    if (safeDocumentUrl(page.url()) !== saved.url) return;
    try {
      const clock = await this.navigationTiming(page);
      if (clock?.origin !== saved.timeOrigin) return;
      this.lastStatus = saved.httpStatus;
      this.lastStatusSource = saved.httpStatusSource;
      this.lastChallenge = saved.cloudflareChallenge;
      this.lastResponseUrl = saved.url;
      this.lastFetchedAt = new Date(saved.timeOrigin).toISOString();
      this.pendingChallenge = saved.pendingChallenge;
    } catch { /* A changing document cannot inherit historical HTTP evidence. */ }
  }

  private async saveCheckpoint(): Promise<void> {
    const page = this.page;
    if (!this.lockToken || !this.browserId || !page || page.isClosed()) return;
    const url = safeDocumentUrl(page.url());
    if (!url || this.lastStatusSource === 'browser_fetch_response') return;
    const state = JSON.stringify([this.browserId, url, this.lastStatus, this.lastStatusSource, this.lastChallenge, this.lastStarted, this.cooldownUntil, this.pendingChallenge, this.lastFetchedAt]);
    if (state === this.lastCheckpointState) return;
    this.lastCheckpointState = state;
    try {
      const clock = await this.navigationTiming(page);
      if (!clock) return;
      const sameDocumentUrl = this.lastResponseUrl === url;
      await writeSessionCheckpoint(this.config.dataDir, {
        version: 1, browserId: this.browserId, url, timeOrigin: clock.origin,
        httpStatus: sameDocumentUrl ? this.lastStatus : 0,
        httpStatusSource: sameDocumentUrl ? this.lastStatusSource : 'unknown',
        cloudflareChallenge: sameDocumentUrl && this.lastChallenge,
        lastStarted: this.lastStarted, cooldownUntil: this.cooldownUntil,
        ...(this.pendingChallenge ? { pendingChallenge: this.pendingChallenge } : {}),
      });
    } catch { /* Timing metadata is optional; the live browser remains authoritative. */ }
  }

  private async pace(signal?: AbortSignal): Promise<void> {
    if (this.cooldownUntil > Date.now()) throw new ForumError('RATE_LIMITED', 'The browser session is waiting for the forum Retry-After cooldown.', { retryAfterMs: this.cooldownUntil - Date.now() });
    const waitMs = Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now());
    if (waitMs) await pause(waitMs, signal);
    checkCancelled(signal);
    this.lastStarted = Date.now();
  }

  private async snapshot(page: Page, signal?: AbortSignal): Promise<Snapshot> {
    const sourceUrl = safeDocumentUrl(page.url());
    if (!sourceUrl) throw new ForumError('UNSAFE_REDIRECT', 'The browser document is outside the supported public forum read routes.');
    let html: string;
    const content = await this.observe(() => page.content(), this.config.timeoutMs, signal);
    if (content === undefined) throw new ForumError('NAVIGATION_IN_PROGRESS', 'The browser document is changing or not responding. Retry after the normal page navigation settles.');
    html = content;
    if (Buffer.byteLength(html, 'utf8') > this.config.maxResponseBytes) throw new ForumError('RESPONSE_TOO_LARGE', 'The rendered forum document exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
    let fetchedAt = this.lastFetchedAt;
    if (!fetchedAt || this.lastResponseUrl !== sourceUrl) {
      let origin = 0;
      try {
        const navigation = await this.navigationTiming(page, signal);
        origin = navigation?.origin ?? 0;
        if (!this.lastStatus && navigation?.status) {
          this.lastStatus = navigation.status;
          this.lastStatusSource = 'performance_navigation';
        }
      } catch { /* Preserve an explicit unknown HTTP status if the prior response cannot be recovered. */ }
      fetchedAt = new Date(Number.isFinite(origin) && origin > 0 && origin <= Date.now() ? origin : Date.now()).toISOString();
      this.lastFetchedAt = fetchedAt;
      this.lastResponseUrl = sourceUrl;
    }
    return { html, sourceUrl, fetchedAt, cacheHit: false, encoding: 'utf-8', transport: 'existing_document', httpStatus: this.lastStatus || null, httpStatusSource: this.lastStatusSource, access: browserAccess(html, this.lastStatus, this.lastChallenge) };
  }

  private async inspect(page: Page, signal?: AbortSignal): Promise<Snapshot> {
    let snapshot = await this.snapshot(page, signal);
    const deadline = Date.now() + this.config.challengeWaitMs;
    while (snapshot.access === 'challenge' && Date.now() < deadline && !page.isClosed() && !this.closing) {
      await pause(Math.min(500, Math.max(1, deadline - Date.now())), signal);
      snapshot = await this.snapshot(page, signal);
    }
    return snapshot;
  }

  private readable(snapshot: Snapshot, requestedUrl = this.requestedUrl ?? snapshot.sourceUrl): BrowserResult {
    if (snapshot.access === 'challenge') {
      this.pendingChallenge ??= requestedUrl;
      this.activity.challengeBlocks++;
      throw new ForumError('CHALLENGE_REQUIRED', this.attached
        ? 'Complete the normal site verification in the explicitly attached browser, then retry. The server never restarts or closes that browser.' : this.actualHeadless
        ? 'This browser profile requires normal site verification. Stop this MCP, close its dedicated headless browser, run auth with a visible browser, then reconnect. No solver or automatic visible fallback is used.'
        : 'Complete the normal Cloudflare verification in the dedicated browser window, then retry the same tool. The verification page is preserved.', { url: this.pendingChallenge, requestedUrl, headless: this.actualHeadless, challengeScope: 'session', pagePreserved: true });
    }
    if (snapshot.access === 'login_required') throw new ForumError('LOGIN_REQUIRED', 'The requested forum page requires sign-in. This server never fills credentials or automates sign-in.', { url: requestedUrl });
    if (snapshot.access === 'rate_limited') {
      this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + 1000);
      throw new ForumError('RATE_LIMITED', 'The forum rate-limited the browser session.', { retryAfterMs: this.cooldownUntil - Date.now() });
    }
    if (snapshot.access !== 'ready') throw new ForumError('PAGE_UNAVAILABLE', 'The browser did not receive a readable public forum document.');
    this.pendingChallenge = undefined;
    const { access: _, ...result } = snapshot;
    return result;
  }

  private async stopLoading(page: Page, generation: number): Promise<void> {
    try {
      if (this.config.browserEngine === 'chromium') {
        const session = await page.context().newCDPSession(page);
        try { if (this.navigationGeneration === generation) await session.send('Page.stopLoading'); } finally { await session.detach(); }
      } else if (this.navigationGeneration === generation) await page.evaluate(() => window.stop());
    } catch { /* A closed or detached tab has no active load to stop. */ }
  }

  private async navigate(page: Page, url: string, signal?: AbortSignal): Promise<BrowserResult> {
    const generation = ++this.navigationGeneration;
    await this.pace(signal);
    this.requestedUrl = url;
    this.blockedNavigation = false;
    let response: BrowserResponse | null;
    const guard = async (route: Route) => {
      const request = route.request();
      let redirectCount = 0;
      for (let previous = request.redirectedFrom(); previous && redirectCount <= 3; previous = previous.redirectedFrom()) redirectCount++;
      if (request.isNavigationRequest() && request.frame() === page.mainFrame() && (redirectCount > 3 || !browserNavigationAllowed(request.url(), request.method()))) {
        this.blockedNavigation = true;
        await route.abort('blockedbyclient').catch(() => {});
      } else await route.continue().catch(() => {});
    };
    this.routeListener = guard;
    try {
      checkCancelled(signal);
      await interruptible(page.route('**/*', guard), signal);
      this.activity.navigations++;
      response = await interruptible(page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.timeoutMs }), signal, () => {
        // Stop just this tab's load; never close an explicitly attached browser.
        void this.stopLoading(page, generation);
      });
      checkCancelled(signal);
    }
    catch {
      checkCancelled(signal);
      if (this.blockedNavigation) throw new ForumError('UNSAFE_REDIRECT', 'The forum attempted an unsupported top-level browser navigation.');
      // Retain normal challenge state, including a navigation that timed out during verification.
      const snapshot = await this.snapshot(page, signal).catch(() => undefined);
      if (snapshot?.access === 'challenge') return this.readable(snapshot);
      throw new ForumError('NAVIGATION_FAILED', 'The browser could not complete the public forum navigation within the configured timeout.');
    }
    finally {
      await this.observe(() => page.unroute('**/*', guard)).catch(() => {});
      this.routeListener = undefined;
    }
    if (this.blockedNavigation) throw new ForumError('UNSAFE_REDIRECT', 'The forum attempted an unsupported top-level browser navigation.');
    const finalUrl = safeDocumentUrl(page.url());
    if (!finalUrl) throw new ForumError('UNSAFE_REDIRECT', 'The browser reached an unsupported forum route.');
    // The response listener owns current-document evidence. A challenge may have
    // reloaded to a later response while goto or guard cleanup was completing;
    // replaying goto's older response would resurrect that resolved challenge.
    const contentType = response?.headers()['content-type'] ?? '';
    if (response?.ok() && /^(?:application\/(?:rss\+xml|atom\+xml|xml)|text\/xml)\b/i.test(contentType)) {
      const bytes = await interruptible(response.body(), signal, () => { void this.stopLoading(page, generation); });
      if (bytes.byteLength > this.config.maxResponseBytes) throw new ForumError('RESPONSE_TOO_LARGE', 'The RSS/XML response exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
      const encoding = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1] ?? /encoding\s*=\s*["']([^"']+)/i.exec(bytes.subarray(0, 512).toString('ascii'))?.[1] ?? 'utf-8';
      let html: string;
      try { html = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
      catch { throw new ForumError('INVALID_ENCODING', 'The RSS/XML response has an unsupported or malformed encoding.'); }
      this.pendingChallenge = undefined;
      return { html, sourceUrl: finalUrl, fetchedAt: this.lastFetchedAt ?? new Date().toISOString(), cacheHit: false, encoding, transport: 'browser_navigation', httpStatus: this.lastStatus || null, httpStatusSource: this.lastStatusSource };
    }
    return { ...this.readable(await this.inspect(page, signal)), transport: 'browser_navigation' };
  }

  private remember(key: string, result: BrowserResult): void {
    const old = this.cache.get(key);
    if (old) { this.cacheBytes -= old.bytes; this.cache.delete(key); }
    const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
    if (this.config.cacheTtlMs <= 0 || this.config.maxCacheEntries <= 0 || bytes > MAX_CACHE_BYTES) return;
    this.cache.set(key, { result, bytes, expiresAt: Date.now() + this.config.cacheTtlMs });
    this.cacheBytes += bytes;
    while (this.cache.size > this.config.maxCacheEntries || this.cacheBytes > MAX_CACHE_BYTES) {
      const first = this.cache.keys().next().value;
      if (first === undefined) break;
      this.cacheBytes -= this.cache.get(first)!.bytes;
      this.cache.delete(first);
    }
  }

  private async document(page: Page, url: string, fresh: boolean, signal?: AbortSignal): Promise<BrowserResult> {
    const currentUrl = safeDocumentUrl(page.url());
    let current = currentUrl ? await this.snapshot(page, signal) : undefined;
    const resumingChallenge = !!this.pendingChallenge || current?.access === 'challenge';
    // A different queued tool must never navigate away from verification.
    if (current?.access === 'challenge') {
      this.pendingChallenge ??= this.requestedUrl ?? current.sourceUrl;
      current = await this.inspect(page, signal);
      if (current.access !== 'ready') return this.readable(current, url);
    }
    if (current && current.sourceUrl === url && (resumingChallenge || !fresh && this.config.cacheTtlMs > 0 && Date.now() - Date.parse(current.fetchedAt) <= this.config.cacheTtlMs)) {
      this.activity.reusedDocuments++;
      return this.readable(current, url);
    }
    if (current?.access === 'ready') this.pendingChallenge = undefined;
    if (this.config.browserFetch && current?.access === 'ready') {
      await this.pace(signal);
      this.activity.browserFetches++;
      const fetched = await readInBrowser(page, url, this.config.timeoutMs, fresh, this.config.maxResponseBytes, signal);
      checkCancelled(signal);
      if (fetched.ok) {
        if (fetched.status === 429 || fetched.status === 503 && fetched.retryAfter) this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + browserRetryAfter(fetched.retryAfter));
        const access = browserAccess(fetched.html, fetched.status, fetched.cloudflareChallenge);
        // A fetch cannot display verification. Leave its result separate from the current DOM.
        if (access !== 'challenge') return this.readable({ html: fetched.html, sourceUrl: fetched.url, fetchedAt: fetched.fetchedAt, encoding: fetched.encoding, cacheHit: false, transport: 'browser_fetch', httpStatus: fetched.status, httpStatusSource: 'browser_fetch_response', access }, url);
      } else if (fetched.reason === 'too_large') throw new ForumError('RESPONSE_TOO_LARGE', 'The browser response exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
      else if (fetched.reason === 'timeout') throw new ForumError('TIMEOUT', 'The same-origin browser read did not finish within the configured timeout.');
      else if (fetched.reason === 'invalid_encoding') throw new ForumError('INVALID_ENCODING', 'The same-origin browser response has an unsupported or malformed encoding.');
    }
    return this.navigate(page, url, signal);
  }

  read(input: string, options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<BrowserResult> {
    const url = publicReadUrl(input).href;
    const generation = this.cacheGeneration;
    return this.enqueue(async signal => {
      const cached = this.cache.get(url);
      if (!options.fresh && cached && cached.expiresAt > Date.now()) { this.activity.cacheHits++; return { ...cached.result, cacheHit: true }; }
      const page = await this.start(signal);
      const result = await this.document(page, url, options.fresh ?? false, signal);
      checkCancelled(signal);
      if (generation === this.cacheGeneration) this.remember(url, result);
      return { ...result };
    }, options.signal);
  }

  openSession(signal?: AbortSignal): Promise<SessionStatus> {
    return this.enqueue(async signal => {
      const page = await this.start(signal);
      if (!safeDocumentUrl(page.url())) {
        try { await this.navigate(page, HOME, signal); }
        catch (error) { if (!(error instanceof ForumError) || !['CHALLENGE_REQUIRED', 'LOGIN_REQUIRED', 'RATE_LIMITED', 'PAGE_UNAVAILABLE'].includes(error.code)) throw error; }
      }
      return this.statusInPage(page, signal);
    }, signal);
  }

  private baseStatus(): Omit<SessionStatus, 'state' | 'authenticated' | 'authenticationEvidence'> {
    return { headless: this.actualHeadless, browserOwnership: this.attached ? 'attached' : 'managed', browserEngine: this.config.browserEngine, reusedBrowser: this.reused, persistentProfile: true, profileDataExcludedFromResults: true, keepBrowserAlive: this.attached || this.config.keepBrowserAlive, retryAfterMs: Math.max(0, this.cooldownUntil - Date.now()), pendingReads: this.pending, cacheEntries: this.cache.size, cacheBytes: this.cacheBytes, httpStatus: this.lastStatus || null, httpStatusSource: this.lastStatusSource, activity: { ...this.activity }, challengeScope: 'session', navigationInterception: 'mcp_navigation_only', checkpointRestored: this.checkpointRestored };
  }

  private async statusInPage(page: Page, signal?: AbortSignal): Promise<SessionStatus> {
    const snapshot = await this.snapshot(page, signal);
    const $ = load(snapshot.html);
    // Post bodies can contain copied login/logout links; only navigation chrome is evidence.
    const controls = $('#top_info,#upper_section,#user_area,#header,.welcome,nav,header');
    const logout = controls.find('a[href*="action=logout"]').filter((_, element) => $(element).parents('#forumposts,.post,.inner,blockquote,.quote,pre,code').length === 0).length > 0;
    const guest = controls.find('form[action*="action=login"],a[href*="action=login"]').filter((_, element) => $(element).parents('#forumposts,.post,.inner,blockquote,.quote,pre,code').length === 0).length > 0;
    if (snapshot.access === 'challenge') this.pendingChallenge ??= this.requestedUrl ?? snapshot.sourceUrl;
    return { ...this.baseStatus(), state: snapshot.access, authenticated: snapshot.access === 'ready' ? logout ? true : guest ? false : null : null, authenticationEvidence: snapshot.access === 'ready' && logout ? 'logout_control' : snapshot.access === 'ready' && guest ? 'guest_login_control' : 'unknown', url: snapshot.sourceUrl, fetchedAt: snapshot.fetchedAt,
      ...(snapshot.access === 'challenge' ? { guidance: this.attached ? 'Complete normal site verification in the explicitly attached browser, then retry. The server never launches, replaces or closes that browser.' : this.actualHeadless ? 'Close the dedicated headless browser, run auth with a visible browser and complete normal site verification before retrying.' : 'Complete the normal verification in the dedicated browser window, then retry. No challenge is solved automatically.' } : {}),
    };
  }

  status(signal?: AbortSignal): Promise<SessionStatus> {
    return this.enqueue(async signal => {
      const status = this.page && !this.page.isClosed() && this.context && (this.browser?.isConnected() ?? this.config.browserEngine === 'camoufox')
        ? await this.statusInPage(this.page, signal)
        : { ...this.baseStatus(), state: 'not_started' as const, authenticated: null, authenticationEvidence: 'unknown' as const };
      return { ...status, pendingReads: Math.max(0, this.pending - 1) };
    }, signal);
  }

  cacheStats() { return { entries: this.cache.size, bytes: this.cacheBytes, maxBytes: MAX_CACHE_BYTES, ttlMs: this.config.cacheTtlMs }; }

  clearCache(): { clearedEntries: number; cacheEntries: 0; cacheBytes: 0; persistentContentStorage: false } {
    const clearedEntries = this.cache.size;
    this.cache.clear(); this.cacheBytes = 0; this.cacheGeneration++;
    return { clearedEntries, cacheEntries: 0, cacheBytes: 0, persistentContentStorage: false };
  }

  private async removeListeners(): Promise<void> {
    const browser = this.browser;
    const page = this.page;
    if (page && this.navigationListener) page.off('response', this.navigationListener);
    if (page && this.downloadListener) page.off('download', this.downloadListener);
    if (page && this.routeListener) await page.unroute('**/*', this.routeListener).catch(() => {});
    if (browser && this.disconnectedListener) browser.off('disconnected', this.disconnectedListener);
    this.navigationListener = undefined; this.downloadListener = undefined; this.routeListener = undefined; this.disconnectedListener = undefined;
  }

  private async detach(closeBrowser: boolean): Promise<boolean> {
    // Ownership supersedes keep-alive settings, including explicit close_session.
    if (this.attached) closeBrowser = false;
    const browser = this.browser;
    await this.removeListeners();
    let closed = false;
    if (this.config.browserEngine === 'camoufox') {
      if (this.context) { await this.context.close().catch(() => {}); closed = true; }
    } else if (browser?.isConnected()) {
      if (closeBrowser) {
        const cdp = await browser.newBrowserCDPSession().catch(() => undefined);
        if (cdp) { await cdp.send('Browser.close').catch(() => {}); closed = true; }
      }
      // For a browser attached through CDP, close() disconnects this client.
      await browser.close().catch(() => {});
    } else if (closeBrowser && this.child && this.child.exitCode === null) { this.child.kill(); closed = true; }
    this.child?.unref();
    this.child = undefined; this.browser = undefined; this.context = undefined; this.page = undefined;
    this.browserId = undefined; this.checkpointRestored = false; this.lastCheckpointState = undefined;
    this.navigationListener = undefined; this.downloadListener = undefined; this.routeListener = undefined; this.disconnectedListener = undefined;
    this.lastFetchedAt = undefined; this.lastResponseUrl = undefined; this.lastStatus = 0; this.lastStatusSource = 'unknown'; this.lastChallenge = false; this.pendingChallenge = undefined; this.requestedUrl = undefined;
    this.clearCache();
    return closed;
  }

  closeSession(signal?: AbortSignal): Promise<{ closed: boolean; detached: boolean; profileRetained: true }> {
    return this.enqueue(async signal => {
      await this.lock();
      try {
        if (this.config.browserEngine === 'chromium' && !this.browser?.isConnected()) this.browser = await this.connect(signal);
        const detached = !!this.context || !!this.browser?.isConnected();
        const closed = await this.detach(true);
        return { closed, detached, profileRetained: true as const };
      } finally { await this.unlock(); }
    }, signal);
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.reads.settled();
    try { await this.saveCheckpoint(); await this.detach(!this.config.keepBrowserAlive); }
    finally { await this.unlock(); }
  }
}
