import { setTimeout as delay } from 'node:timers/promises';
import { load } from 'cheerio';
import { browserAccess, safeDocumentUrl } from './browser.js';
import { validateHtmlSolverUrl, type Config } from './config.js';
import { ForumError } from './errors.js';
import { MAX_CACHE_BYTES, MAX_PENDING_REQUESTS, publicReadUrl, type HttpResult } from './http.js';

type Cached = { result: HttpResult; expiresAt: number; bytes: number };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function solveFailure(envelope: Record<string, unknown>): never {
  // Recognize only the helper's bounded known timeout sentence. Diagnostics,
  // page text, driver paths and cookies are never copied into public errors.
  const timeout = typeof envelope.message === 'string' && envelope.message.length <= 4096
    && /^(?:Error: )?Error solving the challenge\. Timeout after \d+(?:\.\d+)? seconds\.$/i.test(envelope.message);
  if (timeout) throw new ForumError('HTML_SOLVER_TIMEOUT', 'The local HTML solver exhausted its configured challenge-solving deadline.');
  throw new ForumError('HTML_SOLVER_FAILED', 'The local solver could not obtain readable public forum HTML.');
}

/** Real rendered HTML through a local FlareSolverr-compatible helper, never the forum API. */
export class HtmlSolverClient {
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private closed = false;
  private lastStarted = 0;
  private cooldownUntil = 0;
  private cache = new Map<string, Cached>();
  private cacheBytes = 0;
  private generation = 0;
  private requests = 0;

  constructor(private readonly config: Config, private readonly fetchImpl: typeof fetch = fetch) {}

  async get(input: string, options: { fresh?: boolean } = {}): Promise<HttpResult> {
    const url = publicReadUrl(input).href;
    if (this.closed) throw new ForumError('TRANSPORT_CLOSED', 'The unattended HTML transport has closed.');
    if (!this.config.htmlSolverUrl) throw new ForumError('HTML_SOLVER_NOT_CONFIGURED', 'Configure a local HTML solver endpoint before using this transport.');
    if (this.pending >= MAX_PENDING_REQUESTS) throw new ForumError('CLIENT_BUSY', 'Too many pending unattended HTML reads.');
    this.pending++;
    const generation = this.generation;
    const task = this.queue.then(async () => {
      const cached = this.cache.get(url);
      if (!options.fresh && cached && cached.expiresAt > Date.now()) return { ...cached.result, cacheHit: true };
      if (this.cooldownUntil > Date.now()) throw new ForumError('RATE_LIMITED', 'The HTML solver is waiting for the forum cooldown.', { retryAfterMs: this.cooldownUntil - Date.now() });
      await delay(Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now()));
      this.lastStarted = Date.now();
      const result = await this.request(url);
      if (generation === this.generation) this.remember(url, result);
      return { ...result };
    });
    this.queue = task.catch(() => {});
    try { return await task; }
    finally { this.pending--; }
  }

  private async request(url: string): Promise<HttpResult> {
    const endpoint = validateHtmlSolverUrl(this.config.htmlSolverUrl!);
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // JSON escaping can expand one source byte sixfold. Cookies/metadata have a
    // separate small allowance and are discarded, never imported or returned.
    const maxEnvelopeBytes = 6 * this.config.maxResponseBytes + 65_536;
    const operation = (async () => {
      this.requests++;
      const response = await this.fetchImpl(endpoint, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        // No session ID: the helper owns and destroys a temporary browser in
        // its finally block, including failed solves. No orphaned MCP sessions.
        body: JSON.stringify({ cmd: 'request.get', url, maxTimeout: this.config.htmlSolverTimeoutMs }),
      });
      // A reachable helper returns supported solve errors as HTTP 4xx/5xx JSON.
      // Never interpret redirects or an HTTP error carrying success as evidence.
      if ((!response.ok && (response.status < 400 || response.status > 599)) || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '') || !response.body) {
        void response.body?.cancel().catch(() => {});
        throw new ForumError('HTML_SOLVER_UNAVAILABLE', 'The local HTML solver did not return a successful JSON response.');
      }
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxEnvelopeBytes) {
        void response.body.cancel().catch(() => {});
        throw new ForumError('RESPONSE_TOO_LARGE', 'The HTML solver response exceeds the configured byte limit.');
      }
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const part = await reader.read();
        if (controller.signal.aborted) throw new ForumError('HTML_SOLVER_TIMEOUT', 'The unattended HTML read exceeded its deadline.');
        if (part.done) break;
        total += part.value.byteLength;
        if (total > maxEnvelopeBytes) {
          void reader.cancel().catch(() => {});
          throw new ForumError('RESPONSE_TOO_LARGE', 'The HTML solver response exceeds the configured byte limit.');
        }
        chunks.push(part.value);
      }
      let envelope: unknown;
      try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total))); }
      catch { throw new ForumError('HTML_SOLVER_INVALID_RESPONSE', 'The local HTML solver returned malformed JSON.'); }
      if (!response.ok && (!object(envelope) || envelope.status !== 'error')) throw new ForumError('HTML_SOLVER_UNAVAILABLE', 'The local HTML solver returned an unsupported HTTP error response.');
      if (!object(envelope)) throw new ForumError('HTML_SOLVER_INVALID_RESPONSE', 'The local HTML solver returned an invalid result.');
      // Solver error messages may contain page content, tokens or driver paths.
      if (envelope.status !== 'ok') solveFailure(envelope);
      const solution = envelope.solution;
      if (!object(solution) || typeof solution.response !== 'string' || typeof solution.url !== 'string'
        || !Number.isInteger(solution.status) || (solution.status as number) < 100 || (solution.status as number) > 599) {
        throw new ForumError('HTML_SOLVER_INVALID_RESPONSE', 'The local HTML solver omitted its rendered document or source URL.');
      }
      if (Buffer.byteLength(solution.response, 'utf8') > this.config.maxResponseBytes) throw new ForumError('RESPONSE_TOO_LARGE', 'The rendered forum HTML exceeds the configured byte limit.');
      const sourceUrl = safeDocumentUrl(solution.url);
      if (!sourceUrl) throw new ForumError('UNSAFE_REDIRECT', 'The HTML solver reached an unsupported public forum route.');
      const access = browserAccess(solution.response, solution.status as number);
      if (access === 'challenge') throw new ForumError('HTML_SOLVER_FAILED', 'The solver returned an unresolved verification page rather than forum HTML.');
      if (access === 'login_required') throw new ForumError('LOGIN_REQUIRED', 'The requested forum document requires sign-in. The HTML solver reads public pages only.');
      if (access === 'rate_limited') {
        this.cooldownUntil = Date.now() + 60_000;
        throw new ForumError('RATE_LIMITED', 'The forum rate-limited the unattended HTML read.', { retryAfterMs: 60_000 });
      }
      if (access !== 'ready') throw new ForumError('PAGE_UNAVAILABLE', 'The HTML solver did not receive a readable public document.');
      let html = solution.response;
      if (new URLSearchParams(new URL(url).search.slice(1).replace(/;/g, '&')).get('action') === '.xml') {
        // Chrome renders text/XML feeds as an escaped standalone <pre>. Decode
        // that specific viewer once, only for a validated feed request. Normal
        // topic code blocks must remain unchanged, including entity spelling.
        const $ = load(html);
        const pre = $('body > pre:only-child');
        const xml = pre.text().trimStart();
        if (pre.length === 1 && pre.children().length === 0 && /^(?:<\?xml\s[\s\S]*?\?>\s*)?<rss\b/.test(xml)) html = xml;
      }
      // FlareSolverr 3.x hardcodes solution.status=200 in Selenium. Do not
      // misrepresent that synthetic value as an observed forum HTTP status.
      return { html, sourceUrl, fetchedAt: new Date().toISOString(), cacheHit: false, encoding: 'utf-8', transport: 'solver_html' as const, httpStatus: null, httpStatusSource: 'unknown' as const };
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        void reader?.cancel().catch(() => {});
        reject(new ForumError('HTML_SOLVER_TIMEOUT', 'The unattended HTML read exceeded its deadline.'));
      }, this.config.htmlSolverTimeoutMs + 5000);
    });
    try { return await Promise.race([operation, timeout]); }
    catch (error) {
      if (error instanceof ForumError) throw error;
      throw new ForumError('HTML_SOLVER_UNAVAILABLE', 'The local HTML solver is unavailable. Start the configured helper and retry.');
    } finally {
      if (timer) clearTimeout(timer);
      try { reader?.releaseLock(); } catch { /* A cancelled read may still be settling. */ }
    }
  }

  private remember(key: string, result: HttpResult): void {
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

  clearCache(): void { this.generation++; this.cache.clear(); this.cacheBytes = 0; }
  status() { return { configured: !!this.config.htmlSolverUrl, backend: 'flaresolverr', temporaryBrowserPerRead: true, pendingReads: this.pending, requests: this.requests, cacheEntries: this.cache.size, cacheBytes: this.cacheBytes, timeoutMs: this.config.htmlSolverTimeoutMs }; }
  async close(): Promise<void> { this.closed = true; await this.queue; this.clearCache(); }
}
