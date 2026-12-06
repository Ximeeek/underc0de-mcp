import { CancellableReads, checkCancelled, interruptible, pause, TOOL_DEADLINE_MS } from './cancellation.js';
import type { Config } from './config.js';
import { ForumError } from './errors.js';

export type HttpResult = {
  html: string;
  sourceUrl: string;
  fetchedAt: string;
  cacheHit: boolean;
  encoding: string;
  transport?: 'http' | 'browser_navigation' | 'existing_document' | 'browser_fetch' | 'solver_html';
  httpStatus?: number | null;
  httpStatusSource?: 'http_response' | 'navigation_response' | 'performance_navigation' | 'browser_fetch_response' | 'unknown';
};
type Cached = { result: HttpResult; expiresAt: number; bytes: number };
export const FORUM_ORIGIN = 'https://underc0de.org';
/** Serialized UTF-8 cache budget; JavaScript heap overhead is additional. */
export const MAX_CACHE_BYTES = 32 * 1024 * 1024;
export const MAX_PENDING_REQUESTS = 32;
const MAX_REDIRECTS = 3;
const MAX_RETRY_WAIT_MS = 10_000;
const MAX_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const ID_OFFSET = /^[1-9]\d{0,9}\.(?:\d{1,9}|msg[1-9]\d{0,11})$/;
const SEO_FORUM = /^\/foro\/(?:[a-zA-Z0-9_%~-]+\/){1,5}$/;
const RESERVED = new Set(['admin', 'login', 'login2', 'logout', 'register', 'register2', 'reminder', 'activate', 'profile', 'pm', 'post', 'post2', 'modify', 'modifycat', 'remove', 'removetopic2', 'deletemsg', 'report', 'reporttm', 'markasread', 'notify', 'notifyboard', 'notifytopic', 'vote', 'poll', 'pollvote', 'lock', 'lockvoting', 'movetopic', 'splittopics', 'mergetopics', 'quickmod', 'quickmod2', 'jsoption', 'theme', 'attachment', 'dlattach']);

function query(url: URL): URLSearchParams {
  // SMF accepts semicolons as query separators; URLSearchParams does not.
  return new URLSearchParams(url.search.slice(1).replace(/;/g, '&'));
}

/** Validate each request and redirect, including semicolon-separated SMF actions. */
export function publicReadUrl(path: string, redirect = false): URL {
  if (typeof path !== 'string' || path.length > 8192 || !path.startsWith('/') || path.startsWith('//') || /[\x00-\x20\x7f\\]/.test(path)) {
    throw new ForumError('INVALID_URL', 'Only bounded relative public forum read paths are allowed.');
  }
  let url: URL;
  try { url = new URL(path, FORUM_ORIGIN); }
  catch { throw new ForumError('INVALID_URL', 'The public forum path is malformed.'); }
  if (url.origin !== FORUM_ORIGIN || url.username || url.password || (url.hash && !/^#msg\d+$/.test(url.hash))) {
    throw new ForumError('INVALID_URL', 'Only anonymous reads on the fixed forum origin are allowed.');
  }
  if (/%(?:2f|5c|3f|23|3b|00|0a|0d)/i.test(url.pathname)) throw new ForumError('INVALID_URL', 'Encoded path delimiters are not supported public forum routes.');
  url.hash = '';
  const params = query(url);
  const entries = [...params];
  const seen = new Set<string>();
  for (const [key, value] of entries) {
    if (seen.has(key) || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw new ForumError('INVALID_URL', 'Duplicate or oversized forum query parameters are not allowed.');
    seen.add(key);
  }
  let segments: string[];
  try { segments = decodeURIComponent(url.pathname).toLowerCase().split('/').filter(Boolean); }
  catch { throw new ForumError('INVALID_URL', 'The public forum path has malformed percent encoding.'); }
  if (segments.some(part => RESERVED.has(part))) throw new ForumError('INVALID_URL', 'Account, write and download routes are not supported.');
  if (url.pathname === '/foro' || url.pathname === '/foro/' || SEO_FORUM.test(url.pathname)) {
    if (entries.length === 0) return url;
    throw new ForumError('INVALID_URL', 'Public SEO read paths must not include action parameters.');
  }
  if (url.pathname !== '/foro/index.php') throw new ForumError('INVALID_URL', 'Unsupported public forum read route.');
  if (entries.length === 0) return url;
  const action = params.get('action');
  if (action === 'search' && entries.length === 1) return url;
  if (!action && entries.length === 1) {
    const [key, value] = entries[0]!;
    if ((key === 'board' || key === 'topic') && ID_OFFSET.test(value)) return url;
    if (key === 'msg' && /^[1-9]\d{0,11}$/.test(value)) return url;
  }
  if (action === '.xml') {
    const allowed = new Set(['action', 'type', 'sa', 'limit', 'board', 'c']);
    if (entries.every(([key]) => allowed.has(key)) && (params.get('type') === null || params.get('type') === 'rss2') &&
      (params.get('sa') === null || params.get('sa') === 'recent') &&
      (params.get('limit') === null || /^(?:[1-9]|[1-4]\d|50)$/.test(params.get('limit')!)) &&
      ['board', 'c'].every(key => params.get(key) === null || /^[1-9]\d{0,9}$/.test(params.get(key)!))) return url;
  }
  if (action === 'search2') {
    const allowed = new Set(['dummy', 'action', 'search', 'searchtype', 'userspec', 'minage', 'maxage', 'show_complete', 'subject_only', 'sort', 'advanced', 'start', 'params']);
    const valid = entries.every(([key, value]) => {
      if (/^brd\[[1-9]\d{0,9}\]$/.test(key)) return key === `brd[${value}]`;
      if (!allowed.has(key)) return false;
      if (['dummy', 'show_complete', 'subject_only', 'advanced'].includes(key)) return /^(?:0|1)$/.test(value);
      if (key === 'searchtype') return /^(?:1|2)$/.test(value);
      if (['minage', 'maxage', 'start'].includes(key)) return /^\d{1,9}$/.test(value);
      if (key === 'sort') return /^(?:relevance|num_replies|id_msg)\|(?:asc|desc)$/.test(value);
      if (key === 'search') return value.length >= 1 && value.length <= 1000;
      if (key === 'userspec') return value.length <= 100;
      if (key === 'params') return /^[a-zA-Z0-9+/=_,-]{1,4096}$/.test(value);
      return key === 'action';
    });
    if (valid && (params.has('search') || params.has('params'))) return url;
  }
  throw new ForumError('INVALID_URL', 'Only supported public forum read parameters are allowed.');
}

function contentEncoding(bytes: Uint8Array, contentType: string): string {
  let label = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1];
  if (!label) {
    const head = new TextDecoder('windows-1252').decode(bytes.slice(0, 2048));
    label = /(?:encoding\s*=\s*["']|charset\s*=\s*["']?)([a-zA-Z0-9_-]+)/i.exec(head)?.[1];
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (!label) return 'utf-8';
  if (/^(?:utf-?8|us-ascii)$/i.test(label)) return 'utf-8';
  if (/^(?:iso-?8859-?1|latin-?1|windows-?1252|cp1252)$/i.test(label)) return 'windows-1252';
  throw new ForumError('UNSUPPORTED_ENCODING', 'The public forum returned an unsupported character encoding.');
}

function inspectDocument(html: string): void {
  // Cloudflare scripts also appear on healthy SMF pages. Only challenge templates qualify.
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
  const forumContent = /(?:class\s*=\s*["'][^"']*\bpost\b|id\s*=\s*["'](?:msg\d+|bodyarea)["'])/i.test(html);
  if (!forumContent && ((/^(?:Just a moment|Attention Required!|Access denied)/i.test(title) && /cloudflare|challenge-platform|cf-chl/i.test(html)) || /<form\b[^>]*id\s*=\s*["']challenge-form["']/i.test(html))) {
    throw new ForumError('CHALLENGE_REQUIRED', 'The forum returned a browser verification page. The MCP does not bypass access controls.');
  }
}

/** Anonymous GET-only transport for the public SMF pages and RSS feed. */
export class ForumHttpClient {
  private readonly cache = new Map<string, Cached>();
  private readonly reads = new CancellableReads<HttpResult>(MAX_PENDING_REQUESTS);
  private cacheBytes = 0;
  private cacheGeneration = 0;
  private lastStarted = 0;
  private cooldownUntil = 0;
  private cooldownCode: 'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE' = 'RATE_LIMITED';
  private requests = 0;
  private retries = 0;
  private redirects = 0;
  private hits = 0;
  private deduplicated = 0;
  private lastSuccessAt: string | null = null;

  constructor(private readonly config: Config, private readonly fetchImpl: typeof fetch = fetch) {}

  async get(path: string, options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<HttpResult> {
    checkCancelled(options.signal);
    const url = publicReadUrl(path);
    const key = url.href;
    const cached = this.cache.get(key);
    if (!options.fresh && cached && cached.expiresAt > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      this.hits++;
      return { ...cached.result, cacheHit: true };
    }
    if (cached && cached.expiresAt <= Date.now()) this.removeCached(key);
    const generation = this.cacheGeneration;
    if (this.reads.has(key, options.signal)) this.deduplicated++;
    const result = await this.reads.get(key, options.signal, Math.min(this.config.timeoutMs, TOOL_DEADLINE_MS), async signal => {
      const result = await this.perform(url, signal);
      checkCancelled(signal);
      if (generation === this.cacheGeneration) {
        this.removeCached(key);
        const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
        if (this.config.cacheTtlMs > 0 && this.config.maxCacheEntries > 0 && bytes <= MAX_CACHE_BYTES) {
          this.cache.set(key, { result, expiresAt: Date.now() + this.config.cacheTtlMs, bytes });
          this.cacheBytes += bytes;
          while (this.cache.size > this.config.maxCacheEntries || this.cacheBytes > MAX_CACHE_BYTES) {
            const oldest = this.cache.keys().next().value;
            if (oldest === undefined) break;
            this.removeCached(oldest);
          }
        }
      }
      return result;
    });
    return { ...result };
  }

  status() {
    let validCacheEntries = 0;
    for (const item of this.cache.values()) if (item.expiresAt > Date.now()) validCacheEntries++;
    return {
      origin: FORUM_ORIGIN, authentication: 'anonymous', transport: 'public_html_and_rss',
      networkRequests: this.requests, retries: this.retries, redirects: this.redirects,
      cacheHits: this.hits, deduplicatedRequests: this.deduplicated, inFlightRequests: this.reads.size,
      maxPendingRequests: MAX_PENDING_REQUESTS, cacheEntries: this.cache.size, validCacheEntries,
      cacheBytes: this.cacheBytes, maxCacheBytes: MAX_CACHE_BYTES,
      cacheTtlMs: this.config.cacheTtlMs, maxCacheEntries: this.config.maxCacheEntries,
      requestIntervalMs: this.config.requestIntervalMs, timeoutMs: this.config.timeoutMs,
      maxResponseBytes: this.config.maxResponseBytes, maxRetries: this.config.maxRetries,
      retryAfterMs: Math.max(0, this.cooldownUntil - Date.now()), lastSuccessAt: this.lastSuccessAt,
      persistentStorage: false, cookiesStored: false,
    };
  }

  clearCache() {
    const clearedEntries = this.cache.size;
    this.cache.clear(); this.cacheBytes = 0; this.cacheGeneration++;
    return { clearedEntries, cacheEntries: 0, cacheBytes: 0, persistentStorage: false };
  }

  private removeCached(key: string) {
    const old = this.cache.get(key);
    if (old) { this.cacheBytes -= old.bytes; this.cache.delete(key); }
  }

  private async pace(signal: AbortSignal): Promise<void> {
    const waitMs = Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now());
    if (waitMs) await pause(waitMs, signal);
    checkCancelled(signal);
    this.lastStarted = Date.now();
  }

  private async perform(url: URL, signal: AbortSignal): Promise<HttpResult> {
    if (this.cooldownUntil > Date.now()) throw new ForumError(this.cooldownCode, 'The forum requested a pause before another public read.', { retryAfterMs: this.cooldownUntil - Date.now() });
    for (let attempt = 0; ; attempt++) {
      try {
        checkCancelled(signal);
        const data = await this.attempt(url, attempt, signal);
        const fetchedAt = new Date().toISOString();
        this.lastSuccessAt = fetchedAt;
        return { ...data, fetchedAt, cacheHit: false };
      } catch (error) {
        checkCancelled(signal);
        const failure = error instanceof ForumError ? error : new ForumError('NETWORK_ERROR', 'The public forum could not be reached.');
        const retryable = ['NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM_UNAVAILABLE'].includes(failure.code);
        const supplied = failure.details?.retryAfterMs;
        const waitMs = typeof supplied === 'number' ? supplied : Math.min(1000 * 2 ** attempt, MAX_RETRY_WAIT_MS);
        if (!retryable || attempt >= this.config.maxRetries || waitMs > MAX_RETRY_WAIT_MS) throw failure;
        this.retries++;
        if (waitMs > 0) await pause(Math.ceil(waitMs), signal);
      }
    }
  }

  private async attempt(initial: URL, attempt: number, signal: AbortSignal): Promise<Omit<HttpResult, 'fetchedAt' | 'cacheHit'>> {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    checkCancelled(signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ForumError('TIMEOUT', 'The public forum did not complete within the configured timeout.', { timeoutMs: this.config.timeoutMs }));
      }, this.config.timeoutMs);
    });
    const operation = (async () => {
      let url = initial;
      const visited = new Set<string>();
      for (let hop = 0; ; hop++) {
        if (controller.signal.aborted) throw new ForumError('TIMEOUT', 'The public forum request timed out.');
        if (visited.has(url.href)) throw new ForumError('UNSAFE_REDIRECT', 'The public forum returned a redirect loop.');
        visited.add(url.href);
        await this.pace(signal);
        if (controller.signal.aborted) throw new ForumError('TIMEOUT', 'The public forum request timed out.');
        this.requests++;
        const response = await this.fetchImpl(url, {
          method: 'GET', headers: { Accept: 'text/html,application/rss+xml,application/xml;q=0.9', 'User-Agent': this.config.userAgent },
          redirect: 'manual', signal: controller.signal, credentials: 'omit',
        });
        if (controller.signal.aborted) { this.cancel(response); throw new ForumError('TIMEOUT', 'The public forum request timed out.'); }
        if (response.status >= 300 && response.status < 400) {
          this.cancel(response);
          if (hop >= MAX_REDIRECTS) throw new ForumError('UNSAFE_REDIRECT', 'The public forum returned too many redirects.');
          const location = response.headers.get('location');
          if (!location || /[\x00-\x20\x7f\\]/.test(location)) throw new ForumError('UNSAFE_REDIRECT', 'The public forum returned an invalid redirect.');
          let next: URL;
          try {
            const resolved = new URL(location, url);
            if (resolved.origin !== FORUM_ORIGIN || resolved.username || resolved.password) throw new Error('off origin');
            next = publicReadUrl(resolved.pathname + resolved.search + resolved.hash, true);
          } catch { throw new ForumError('UNSAFE_REDIRECT', 'The public forum attempted a redirect outside the supported public read routes.'); }
          this.redirects++; url = next; continue;
        }
        if (!response.ok) {
          this.cancel(response);
          const status = response.status;
          if (status === 429 || status >= 500) {
            const header = response.headers.get('retry-after');
            const retryAfterMs = this.retryAfter(header, attempt);
            const code = status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE';
            if (status === 429 || header !== null) {
              this.cooldownCode = code;
              this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + retryAfterMs);
            }
            throw new ForumError(code, status === 429 ? 'The public forum rate limit was reached.' : 'The public forum is temporarily unavailable.', { status, retryAfterMs });
          }
          if (status === 404 || status === 410) throw new ForumError('NOT_FOUND', 'The requested public forum page was not found.', { status });
          if (status === 401) throw new ForumError('LOGIN_REQUIRED', 'The forum requires authentication for this resource.', { status });
          if (status === 403 && response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') throw new ForumError('CHALLENGE_REQUIRED', 'The forum requires normal browser verification. Use the browser transport and auth command.', { status });
          if (status === 403) throw new ForumError('ACCESS_DENIED', 'The forum denied this public read request.', { status });
          throw new ForumError('HTTP_ERROR', 'The public forum returned an unsuccessful response.', { status });
        }
        const contentType = response.headers.get('content-type') ?? '';
        if (!/^(?:text\/(?:html|xml)|application\/(?:rss\+xml|atom\+xml|xml|xhtml\+xml))\b/i.test(contentType)) {
          this.cancel(response);
          throw new ForumError('UNEXPECTED_CONTENT', 'Expected a public forum HTML or XML page.');
        }
        const bytes = await this.readBytes(response, controller.signal);
        const encoding = contentEncoding(bytes, contentType);
        let html: string;
        try { html = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
        catch { throw new ForumError('INVALID_ENCODING', 'The public forum returned malformed encoded content.'); }
        if (!html.trim()) throw new ForumError('UNEXPECTED_CONTENT', 'The public forum returned an empty page.');
        inspectDocument(html);
        return { html, sourceUrl: url.href, encoding, httpStatus: response.status, httpStatusSource: 'http_response' as const };
      }
    })();
    try { return await interruptible(Promise.race([operation, timeout]), signal); }
    catch (error) {
      checkCancelled(signal);
      if (error instanceof ForumError) throw error;
      if (controller.signal.aborted) throw new ForumError('TIMEOUT', 'The public forum request timed out.');
      throw new ForumError('NETWORK_ERROR', 'The public forum could not be reached.');
    } finally { if (timer) clearTimeout(timer); signal.removeEventListener('abort', abort); }
  }

  private cancel(response: Response): void { void response.body?.cancel().catch(() => undefined); }

  private retryAfter(header: string | null, attempt: number): number {
    if (header !== null) {
      const trimmed = header.trim();
      if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        const ms = Number(trimmed) * 1000;
        if (Number.isFinite(ms)) return Math.min(ms, MAX_COOLDOWN_MS);
      }
      const date = Date.parse(trimmed);
      if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), MAX_COOLDOWN_MS);
    }
    return Math.min(1000 * 2 ** attempt, MAX_RETRY_WAIT_MS);
  }

  private async readBytes(response: Response, signal: AbortSignal): Promise<Uint8Array> {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > this.config.maxResponseBytes) {
      this.cancel(response);
      throw new ForumError('RESPONSE_TOO_LARGE', 'The forum page exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ForumError('UNEXPECTED_CONTENT', 'The public forum returned an empty page.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const abort = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (signal.aborted) throw new ForumError('TIMEOUT', 'The public forum timed out while reading its page.');
        if (done) break;
        size += value.byteLength;
        if (size > this.config.maxResponseBytes) {
          void reader.cancel().catch(() => undefined);
          throw new ForumError('RESPONSE_TOO_LARGE', 'The forum page exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
        }
        chunks.push(value);
      }
    } finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  }
}
