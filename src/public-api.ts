import { setTimeout as delay } from 'node:timers/promises';
import { load } from 'cheerio';
import type { Config } from './config.js';
import { ForumError } from './errors.js';
import { MAX_CACHE_BYTES, MAX_PENDING_REQUESTS } from './http.js';
import { researchBoards, RESEARCH_BOARDS_VERIFIED_ON } from './research.js';
import { boardReference, topicReference, id, ORIGIN } from './urls.js';

const API_ROOT = 'https://api.underc0de.net/api/v1/forum/';
export const API_MAX_PREFIX = 100;
type Row = Record<string, unknown>;
type Parameters = { board: number; limit: number } | { topic: number; limit: number };
type ApiSource = { url: string; method: 'POST'; parameters: Parameters; fetchedAt: string; cacheHit: boolean; encoding: 'utf-8'; transport: 'official_api'; httpStatus: 200 };
type ApiResponse = { rows: Row[]; source: ApiSource };
type Options = { prefixLimit?: number; fresh?: boolean };
type ReadOptions = Options & { topic: number | string; maxContentChars?: number };

function invalidResponse(): never { throw new ForumError('API_INVALID_RESPONSE', 'The official API returned an unsupported response. No forum content or upstream error text was substituted.'); }
function bounded(value: number, min: number, max: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new ForumError('INVALID_ARGUMENT', `${name} must be between ${min} and ${max}.`);
  return value;
}
function number(row: Row, field: string, min = 0, max = 2_147_483_647): number {
  const value = row[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalidResponse();
  return value;
}
function string(row: Row, field: string, max = 512): string {
  const value = row[field];
  if (typeof value !== 'string' || value.length > max || /\0/.test(value)) invalidResponse();
  return value;
}
/** The official PHP endpoint emits base64, with MIME CR/LF wrapping in bodies. */
export function decodeApiText(value: unknown, maxBytes: number): string {
  const encodedLimit = Math.ceil(maxBytes / 3) * 4;
  if (typeof value !== 'string' || value.length > encodedLimit + Math.ceil(encodedLimit / 76) * 2 + 8) invalidResponse();
  const compact = value.replace(/[\r\n]/g, '');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) invalidResponse();
  const bytes = Buffer.from(compact, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== compact) invalidResponse();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return invalidResponse(); }
}
function title(row: Row): string {
  const decoded = decodeApiText(row.subject, 8192);
  // Decode SMF entities while retaining literal angle brackets as subject data.
  return load('<title>' + decoded.replace(/</g, '&lt;') + '</title>')('title').text();
}
function date(row: Row, field: string) {
  if (row[field] === undefined || row[field] === null || row[field] === 0) return null;
  const unixSeconds = number(row, field, 1, 253_402_300_799);
  return { unixSeconds, iso: new Date(unixSeconds * 1000).toISOString(), timeZone: 'UTC' as const, sourceField: field };
}
const topicUrl = (topicId: number) => `${ORIGIN}/foro/index.php?topic=${topicId}.0`;
const messageUrl = (topicId: number, messageId: number) => `${ORIGIN}/foro/index.php?topic=${topicId}.msg${messageId}#msg${messageId}`;
function windowText(text: string, maxChars: number, start = 0) {
  bounded(start, 0, 16_777_216, 'contentOffset');
  bounded(maxChars, 0, 50_000, 'maxContentChars');
  if (start > text.length) throw new ForumError('INVALID_ARGUMENT', 'contentOffset exceeds this message source markup length.', { contentCharactersTotal: text.length });
  const isHighSurrogate = (index: number) => { const code = text.charCodeAt(index); return code >= 0xD800 && code <= 0xDBFF; };
  const isLowSurrogate = (index: number) => { const code = text.charCodeAt(index); return code >= 0xDC00 && code <= 0xDFFF; };
  if (start > 0 && start < text.length && isHighSurrogate(start - 1) && isLowSurrogate(start)) {
    throw new ForumError('INVALID_ARGUMENT', 'contentOffset cannot split a Unicode character.', { contentCharactersTotal: text.length });
  }
  let end = Math.min(text.length, start + maxChars);
  if (end < text.length && end > start && isHighSurrogate(end - 1) && isLowSurrogate(end)) end--;
  const sourceMarkup = text.slice(start, end);
  end = start + sourceMarkup.length;
  return { format: 'mixed_smf_markup' as const, sourceMarkup, coverage: { contentOffset: start, contentCharactersTotal: text.length, returnedContentCharacters: sourceMarkup.length, nextContentOffset: end < text.length ? end : null, contentTruncated: start > 0 || end < text.length, order: 'original_source_markup', externalUrlsFetched: false, codeExecuted: false } };
}
function coverage(limit: number, returned: number) {
  return { prefixOnly: true, requestedPrefixLimit: limit, returnedRows: returned, upstreamPaginationSupported: false, upstreamTotal: null, exhaustive: false, nextOffset: null, nextPrefixLimit: limit < API_MAX_PREFIX ? Math.min(API_MAX_PREFIX, limit * 2) : null, note: 'The API ignores start/offset/page. Increase prefixLimit within the cap to inspect a larger beginning window. A short response is not proof of complete board/topic coverage.' };
}
function boardId(input: number | string): number {
  const ref = boardReference(input);
  if (ref.offset !== 0) throw new ForumError('API_PAGINATION_UNSUPPORTED', 'The official API does not support native board offsets. Use prefixLimit, or the explicit HTML list_topics tool.');
  if (ref.id !== null) return ref.id;
  const known = typeof input === 'string' ? researchBoards.find(board => new URL(board.url).pathname === new URL(input, ORIGIN).pathname) : undefined;
  if (known) return known.id;
  throw new ForumError('API_NUMERIC_ID_REQUIRED', 'The API requires a numeric board ID. Use api_board_catalog or a numeric SMF board URL; unknown SEO slugs are not guessed.');
}
function topicId(input: number | string): { id: number; messageId: number | null } {
  const ref = topicReference(input);
  if (ref.id === null) throw new ForumError('API_NUMERIC_ID_REQUIRED', 'The API requires a numeric topic ID. Use a topic returned by list_api_topics or a numeric SMF topic URL.');
  if (ref.offset !== 0) throw new ForumError('API_PAGINATION_UNSUPPORTED', 'The official API does not support native topic offsets. Use prefixLimit, or the explicit HTML tools for native pagination.');
  return { id: ref.id, messageId: ref.messageId ?? null };
}

/** Fixed official read-only POSTs; no browser, cookies, API keys, or account endpoints. */
export class PublicForumApi {
  private queue: Promise<unknown> = Promise.resolve();
  private inFlight = new Map<string, Promise<ApiResponse>>();
  private cache = new Map<string, { response: ApiResponse; bytes: number; expires: number }>();
  private cacheBytes = 0;
  private lastStarted = 0;
  private cooldownUntil = 0;
  private closed = false;
  private closing?: Promise<void>;
  private activity = { networkRequests: 0, cacheHits: 0, coalescedReads: 0 };
  constructor(readonly config: Config, private readonly fetchImpl: typeof fetch = fetch) {}

  private async request(action: 'list' | 'replies', parameters: Parameters, fresh: boolean): Promise<ApiResponse> {
    if (this.closed) throw new ForumError('TRANSPORT_CLOSED', 'The official API client has closed.');
    const key = action + ':' + JSON.stringify(parameters);
    const cached = this.cache.get(key);
    if (!fresh && cached && cached.expires > Date.now()) { this.activity.cacheHits++; return { rows: cached.response.rows, source: { ...cached.response.source, parameters: { ...parameters }, cacheHit: true } }; }
    const existing = this.inFlight.get(key);
    if (existing) { this.activity.coalescedReads++; return existing; }
    if (this.inFlight.size >= MAX_PENDING_REQUESTS) throw new ForumError('CLIENT_BUSY', 'Too many pending official API reads.');
    const task = this.queue.then(async () => {
      if (this.cooldownUntil > Date.now()) throw new ForumError('RATE_LIMITED', 'The official API is in its reported cooldown.', { retryAfterMs: this.cooldownUntil - Date.now() });
      await delay(Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now()));
      this.lastStarted = Date.now();
      const result = await this.fetch(action, parameters);
      const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
      if (this.config.cacheTtlMs > 0 && this.config.maxCacheEntries > 0 && bytes <= MAX_CACHE_BYTES) {
        const old = this.cache.get(key); if (old) { this.cacheBytes -= old.bytes; this.cache.delete(key); }
        this.cache.set(key, { response: result, bytes, expires: Date.now() + this.config.cacheTtlMs }); this.cacheBytes += bytes;
        while (this.cache.size > this.config.maxCacheEntries || this.cacheBytes > MAX_CACHE_BYTES) { const first = this.cache.keys().next().value; if (first === undefined) break; this.cacheBytes -= this.cache.get(first)!.bytes; this.cache.delete(first); }
      }
      return result;
    });
    this.queue = task.catch(() => {});
    this.inFlight.set(key, task);
    try { return await task; } finally { if (this.inFlight.get(key) === task) this.inFlight.delete(key); }
  }

  private async fetch(action: 'list' | 'replies', parameters: Parameters): Promise<ApiResponse> {
    const url = API_ROOT + action, controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, body: ReadableStream<Uint8Array> | null | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const operation = (async () => {
      try {
        this.activity.networkRequests++;
        const response = await this.fetchImpl(url, { method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': this.config.userAgent }, body: JSON.stringify(parameters) });
        body = response.body;
        if (controller.signal.aborted) throw new ForumError('TIMEOUT', 'The official API request timed out.');
        if (response.redirected || response.url && response.url !== url) throw new ForumError('API_UNSAFE_REDIRECT', 'The official API redirected outside its exact read endpoint.');
        if (response.status === 429 || response.status === 503 && response.headers.has('retry-after')) {
          const retry = response.headers.get('retry-after')?.trim() ?? '';
          const wait = /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
          const retryAfterMs = Number.isFinite(wait) ? Math.max(1000, Math.min(wait, 7 * 24 * 60 * 60 * 1000)) : 60_000;
          this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + retryAfterMs);
          throw new ForumError('RATE_LIMITED', 'The official API reported a cooldown.', { retryAfterMs });
        }
        if (response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') throw new ForumError('API_CHALLENGE_REQUIRED', 'The official API itself currently requires site verification. No browser fallback or verification interaction was attempted.');
        if ([401, 403].includes(response.status)) throw new ForumError('API_ACCESS_DENIED', 'The official API denied anonymous read access.');
        if (response.status !== 200) throw new ForumError('API_UPSTREAM_ERROR', 'The official forum API did not return its supported HTTP 200 response.', { httpStatus: response.status });
        if (!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '') || !response.body) invalidResponse();
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > this.config.maxResponseBytes) throw new ForumError('RESPONSE_TOO_LARGE', 'The official API response exceeds the configured byte budget.');
        reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
        for (;;) { const part = await reader.read(); if (controller.signal.aborted) throw new ForumError('TIMEOUT', 'The official API request timed out.'); if (part.done) break; size += part.value.byteLength; if (size > this.config.maxResponseBytes) throw new ForumError('RESPONSE_TOO_LARGE', 'The official API response exceeds the configured byte budget.'); chunks.push(part.value); }
        const bytes = new Uint8Array(size); let position = 0; for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
        let data: unknown; try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return invalidResponse(); }
        if (!data || typeof data !== 'object' || Array.isArray(data)) invalidResponse();
        const envelope = data as Row;
        if (envelope.error === true) throw new ForumError('API_UPSTREAM_ERROR', 'The official API reported an upstream error; its message and authentication fields are not returned.');
        if (envelope.error !== false || envelope.ecode !== 200 || !Array.isArray(envelope.emsg) || envelope.emsg.length > parameters.limit || !envelope.emsg.every(row => row && typeof row === 'object' && !Array.isArray(row))) invalidResponse();
        return { rows: envelope.emsg as Row[], source: { url, method: 'POST' as const, parameters: { ...parameters }, fetchedAt: new Date().toISOString(), cacheHit: false, encoding: 'utf-8' as const, transport: 'official_api' as const, httpStatus: 200 as const } };
      } catch (error) { if (error instanceof ForumError) throw error; throw new ForumError(controller.signal.aborted ? 'TIMEOUT' : 'API_NETWORK_ERROR', controller.signal.aborted ? 'The official API request timed out.' : 'The official API could not be reached. No response body or private diagnostics are exposed.'); }
      finally { if (reader) void reader.cancel().catch(() => {}); else void body?.cancel().catch(() => {}); }
    })();
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); void reader?.cancel().catch(() => {}); reject(new ForumError('TIMEOUT', 'The official API request timed out.')); }, this.config.timeoutMs); });
    try { return await Promise.race([operation, timeout]); } finally { if (timer) clearTimeout(timer); }
  }

  catalog() {
    return { boards: researchBoards.map(board => ({ ...board })), source: { kind: 'curated_local_catalog', observedOn: RESEARCH_BOARDS_VERIFIED_ON, live: false }, coverage: { liveDirectoryVerified: false, apiBoardFilterVerified: false, exhaustive: false, note: 'These board IDs were observed in native HTML previously. The API returned identical rows for different selectors, including an invalid board; API rows cannot establish membership in these boards. This is not a live directory.' } };
  }
  async status(fresh = true) {
    const sample = await this.listTopics({ board: 205, prefixLimit: 1, fresh });
    if (!sample.topics.length) throw new ForumError('API_SAMPLE_EMPTY', 'The sample board did not provide a topic. This is not accepted as verified content access.');
    return { service: 'underc0de-mcp', mode: 'live_official_api', accessVerified: true, verificationScope: 'topic_data_only_unverified_board_scope', browserRequired: false, requestedBoardId: 205, sampleTopicId: sample.topics[0]!.id, source: sample.source, activity: { ...this.activity }, coverage: { liveDirectoryVerified: false, boardFilterVerified: false, fullTextSearchVerified: false, exhaustive: false, nativePaginationSupported: false }, limits: { maxPrefixLimit: API_MAX_PREFIX, publishedOperatorQuota: null, persistentContentStorage: false, automaticRetries: false }, retryAfterMs: Math.max(0, this.cooldownUntil - Date.now()) };
  }
  async listTopics(options: { board?: number | string } & Options = {}) {
    const board = boardId(options.board ?? 205), limit = bounded(options.prefixLimit ?? 30, 1, API_MAX_PREFIX, 'prefixLimit');
    const response = await this.request('list', { board, limit }, options.fresh ?? false), seen = new Set<number>();
    const topics = response.rows.map(row => {
      const topic = number(row, 'id_topic', 1); if (seen.has(topic)) invalidResponse(); seen.add(topic);
      const locked = number(row, 'locked', 0, 2), sticky = number(row, 'is_sticky', 0, 1);
      return { id: topic, title: title(row), url: topicUrl(topic), author: { name: string(row, 'poster_name'), memberId: number(row, 'id_member_started') }, published: date(row, 'first_poster_time'), lastActivity: date(row, 'last_poster_time'), lastMessageId: number(row, 'id_last_msg', 1), lastPosterName: string(row, 'last_poster_name'), replies: number(row, 'num_replies'), views: number(row, 'num_views', 0, Number.MAX_SAFE_INTEGER), locked: locked > 0, pinned: sticky === 1 };
    });
    return { requestedBoardId: board, topics, source: response.source, coverage: { ...coverage(limit, topics.length), completeBoard: false, boardFilterVerified: false, topicBoardIdsAvailable: false, scope: 'upstream_window_unverified_board_filter', ordering: 'upstream_order_not_assumed_chronological', boardScopeNote: 'Different board selectors, including an invalid ID, returned identical complete windows during validation. The request parameter is retained as provenance, never as topic membership.' } };
  }
  private async messages(input: number | string, options: Options) {
    const ref = topicId(input), limit = bounded(options.prefixLimit ?? 30, 1, API_MAX_PREFIX, 'prefixLimit');
    const response = await this.request('replies', { topic: ref.id, limit }, options.fresh ?? true), seen = new Set<number>();
    const messages = response.rows.map(row => {
      const topic = number(row, 'id_topic', 1), message = number(row, 'id_msg', 1);
      if (topic !== ref.id || seen.has(message)) invalidResponse(); seen.add(message);
      return { id: message, topicId: topic, url: messageUrl(topic, message), title: title(row), author: { name: string(row, 'poster_name'), memberId: number(row, 'id_member') }, published: date(row, 'poster_time'), modified: date(row, 'modified_time'), modifiedBy: string(row, 'modified_name'), likes: number(row, 'likes', 0, Number.MAX_SAFE_INTEGER), markup: decodeApiText(row.body, this.config.maxResponseBytes) };
    });
    return { ref, messages, source: response.source, coverage: { ...coverage(limit, messages.length), completeTopic: false, replyParentsKnown: false, aiLabelAvailable: false, replyOrdering: 'upstream_order', firstMessageIncludedInObservedApi: true } };
  }
  async readTopic(options: ReadOptions) {
    const max = bounded(options.maxContentChars ?? 6000, 100, 50_000, 'maxContentChars');
    const result = await this.messages(options.topic, options);
    if (!result.messages.length) throw new ForumError('API_TOPIC_EMPTY_OR_INACCESSIBLE', 'The API returned no messages. A missing or inaccessible topic is not accepted as an empty complete discussion.');
    if (result.ref.messageId && !result.messages.some(message => message.id === result.ref.messageId)) throw new ForumError('MESSAGE_NOT_IN_API_WINDOW', 'The exact message is absent from the fetched API prefix. Increase prefixLimit within its cap or use the explicit HTML read_post tool.');
    let remaining = 60_000;
    const messages = result.messages.map(({ markup, ...message }) => { const body = windowText(markup, Math.min(max, remaining)); remaining -= body.coverage.returnedContentCharacters; return { ...message, body }; });
    return { id: result.ref.id, url: topicUrl(result.ref.id), title: messages[0]!.title, requestedMessageId: result.ref.messageId, messages, source: result.source, coverage: { ...result.coverage, contentTruncated: messages.some(message => message.body.coverage.contentTruncated), contentRecovery: 'read_api_post with contentOffset on the original source markup' } };
  }
  async readPost(options: ReadOptions & { messageId?: number; contentOffset?: number }) {
    const ref = topicId(options.topic), target = options.messageId === undefined ? ref.messageId : id(options.messageId, 'messageId');
    if (ref.messageId && target !== ref.messageId) throw new ForumError('INVALID_ARGUMENT', 'The URL message marker and messageId disagree.');
    const max = bounded(options.maxContentChars ?? 12_000, 100, 50_000, 'maxContentChars'), start = bounded(options.contentOffset ?? 0, 0, 16_777_216, 'contentOffset');
    const result = await this.messages(options.topic, { ...options, prefixLimit: options.prefixLimit ?? API_MAX_PREFIX });
    const message = target ? result.messages.find(message => message.id === target) : result.messages[0];
    if (!message) throw new ForumError('MESSAGE_NOT_IN_API_WINDOW', 'The message is absent from this bounded API prefix; absence does not prove deletion or topic completeness.', { requestedMessageId: target, fetchedMessages: result.messages.length });
    const { markup, ...metadata } = message;
    return { topicId: result.ref.id, message: { ...metadata, body: windowText(markup, max, start) }, selection: target ? 'exact_message' : 'first_message_in_api_prefix', source: result.source, coverage: result.coverage };
  }
  async searchTitles(options: Options & { board?: number | string; query: string; match?: 'all' | 'any'; maxResults?: number }) {
    if (typeof options.query !== 'string' || options.query.trim().length < 2 || options.query.trim().length > 200 || /[\x00-\x1f\x7f]/.test(options.query) || options.match !== undefined && !['all', 'any'].includes(options.match)) throw new ForumError('INVALID_ARGUMENT', 'Use a 2–200 character title query and all/any term matching.');
    const maxResults = bounded(options.maxResults ?? 30, 1, 100, 'maxResults'), limit = bounded(options.prefixLimit ?? 30, 1, API_MAX_PREFIX, 'prefixLimit');
    const normalize = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');
    const terms = [...new Set(normalize(options.query.trim()).split(/\s+/))]; if (terms.length > 16) throw new ForumError('INVALID_ARGUMENT', 'Use at most 16 title query terms.');
    const listing = await this.listTopics({ board: options.board, prefixLimit: limit, fresh: options.fresh });
    const results = listing.topics.flatMap(topic => { const matchedTerms = terms.filter(term => normalize(topic.title).includes(term)); return (options.match === 'any' ? matchedTerms.length > 0 : matchedTerms.length === terms.length) ? [{ ...topic, matchedTerms, source: listing.source }] : []; });
    return { method: 'bounded_api_prefix_title_scan', query: options.query.trim(), match: options.match ?? 'all', requestedBoardId: listing.requestedBoardId, results: results.slice(0, maxResults), source: listing.source, coverage: { titleOnly: true, nativeFullTextSearch: false, exhaustive: false, boardFilterVerified: false, scope: 'upstream_window_unverified_board_filter', upstreamPaginationSupported: false, prefixLimit: limit, topicsScanned: listing.topics.length, distinctTopicsScanned: listing.topics.length, matchingTopicsInWindow: results.length, matchingTopicsOmitted: Math.max(0, results.length - maxResults), note: 'Only one API prefix was scanned. Board membership/filtering is unverified; repeated selectors are not independent boards. Zero matches says nothing about message bodies, older topics, or the forum corpus.' } };
  }
  close(): Promise<void> {
    this.closed = true;
    this.closing ??= this.queue.then(() => { this.cache.clear(); this.cacheBytes = 0; });
    return this.closing;
  }
}
