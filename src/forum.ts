import { checkCancelled, deadline, interruptible, TOOL_DEADLINE_MS } from './cancellation.js';
import { ForumError, errorDetails } from './errors.js';
import { type HttpResult } from './http.js';
import type { ForumReadTransport } from './transport.js';
import { parseBoard, parseBoards, parseFeed, parseSearch, parseTopic, type Body } from './parser.js';
import { researchBoards, rankResearchBoard } from './research.js';
import { requireNativeSearchAccess } from './search-capabilities.js';
import { isUnicodeBoundary, truncateUnicode, unicodeEnd } from './unicode.js';
import { ORIGIN, boardPath, boardReference, id, offset, searchPath, topicPath, topicReference, type SearchOptions } from './urls.js';

type ReadOptions = { fresh?: boolean; maxContentChars?: number; signal?: AbortSignal };
const source = (result: HttpResult) => ({ url: result.sourceUrl, fetchedAt: result.fetchedAt, cacheHit: result.cacheHit, encoding: result.encoding, transport: result.transport ?? 'http', httpStatus: result.httpStatus ?? null, httpStatusSource: result.httpStatusSource ?? 'unknown' });
function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) throw new ForumError('INVALID_ARGUMENT', `${name} must be between ${min} and ${max}.`);
  return value;
}

/** A recoverable character window over message text, code, then quotations. */
export function bodyWindow(body: Body, maxChars: number, start = 0) {
  let position = 0;
  let end = start + maxChars, returnedSegments = 0;
  const take = (text: string, segment = false) => {
    const from = position, to = position + text.length;
    position = to;
    if (segment && to > start && from < end && text.length > 0) {
      if (returnedSegments >= 20) end = Math.min(end, from);
      else returnedSegments++;
    }
    if (start > from && start < to && !isUnicodeBoundary(text, start - from)) {
      throw new ForumError('INVALID_ARGUMENT', 'contentOffset cannot split a Unicode character.');
    }
    const begin = Math.max(from, start);
    let stop = Math.min(to, end);
    if (stop > begin) {
      const safeStop = from + unicodeEnd(text, stop - from);
      if (safeStop < stop) end = stop = safeStop;
    }
    return { text: stop > begin ? text.slice(begin - from, stop - from) : '', originalLength: text.length, contentOffset: from, truncated: begin > from || stop < to };
  };
  const text = take(body.text);
  const codeBlocks = body.codeBlocks.map((block, index) => ({ index, language: block.language, quoted: block.quoted, ...take(block.text, true) })).filter(block => block.text.length > 0);
  const quotes = body.quotes.map((quote, index) => ({ index, attribution: truncateUnicode(quote.attribution, 160), attributionTruncated: quote.attribution.length > 160, ...take(quote.text, true) })).filter(quote => quote.text.length > 0);
  function metadata<T>(items: T[], maxItems: number, budget: number): T[] {
    const selected: T[] = [];
    for (const item of items) { const size = JSON.stringify(item).length; if (selected.length < maxItems && size <= budget) { selected.push(item); budget -= size; } }
    return selected;
  }
  const links = metadata(body.links, 10, 3500), media = metadata(body.media, 5, 1000);
  return {
    text: text.text, textWindow: { originalLength: text.originalLength, contentOffset: text.contentOffset, truncated: text.truncated }, codeBlocks, quotes,
    links, media, hiddenLinks: body.hiddenLinks,
    coverage: { contentOffset: start, contentCharactersTotal: position, returnedContentCharacters: Math.max(0, Math.min(position, end) - Math.min(start, position)), nextContentOffset: end < position ? end : null, contentTruncated: start > 0 || end < position, extractionTruncated: body.extractionTruncated, codeBlocksTotal: body.codeBlocks.length, quotesTotal: body.quotes.length, maxSegmentsPerWindow: 20, linksOmitted: body.links.length - links.length, mediaOmitted: body.media.length - media.length, order: 'text_then_code_blocks_then_quotes', externalUrlsFetched: false },
  };
}

export class ForumClient {
  constructor(private readonly http: ForumReadTransport, private readonly limits = { operationTimeoutMs: TOOL_DEADLINE_MS }) {}

  async status(fresh = true, signal?: AbortSignal) {
    const response = await this.http.get('/foro/', { fresh, signal });
    const boards = parseBoards(response.html);
    return { service: 'underc0de-mcp', mode: 'live_public_read_only', accessVerified: boards.length > 0, publicBoards: boards.length, sampleBoardUrl: boards[0]?.url ?? null, source: source(response), transport: this.http.status(), limits: { publishedOperatorQuota: null, searchQueryEncoding: 'utf-8', searchExecutedByStatus: false, pageSizesGuaranteed: false, timezoneVerified: false, persistentContentStorage: false, notes: ['Public HTML/RSS routes are unversioned and may change.', 'A successful status check verifies the directory, not every search or topic.', 'A recent reply does not make an old opening post current.'] } };
  }

  async listBoards(options: { relevantOnly?: boolean; fresh?: boolean; signal?: AbortSignal } = {}) {
    const response = await this.http.get('/foro/', { fresh: options.fresh, ...(options.signal ? { signal: options.signal } : {}) });
    let boards = parseBoards(response.html).map(board => ({ ...board, research: (board.id === null ? undefined : researchBoards.find(curated => curated.id === board.id)) ?? rankResearchBoard(board.name) }));
    if (options.relevantOnly) boards = boards.filter(board => board.research).sort((a, b) => a.research!.priority - b.research!.priority);
    return { boards, source: source(response), coverage: { source: 'live_public_directory', exhaustivePrivateBoards: false, relevanceRanking: 'curated_keywords_on_observed_board_names_not_forum_ranking' } };
  }

  async listTopics(options: { board: number | string; start?: number; fresh?: boolean; signal?: AbortSignal }) {
    const ref = boardReference(options.board), start = offset(options.start ?? ref.offset);
    const response = await this.http.get(boardPath(options.board, start), { fresh: options.fresh, ...(options.signal ? { signal: options.signal } : {}) });
    const parsed = parseBoard(response.html, response.sourceUrl, start);
    return { boardId: ref.id, ...parsed, source: source(response), coverage: { pageOnly: true, originalPublicationDatesAvailable: false, note: 'Board dates describe last replies. Read the opening message for the original date. Pinned topics can precede newer topics.' } };
  }

  async search(options: SearchOptions & { fresh?: boolean; signal?: AbortSignal; maxSnippetChars?: number }) {
    const path = searchPath(options);
    const scope = deadline(options.signal, this.limits.operationTimeoutMs, 'OPERATION_TIMEOUT');
    try {
      const form = await interruptible(this.http.get('/foro/index.php?action=search', { fresh: options.fresh ?? true, signal: scope.signal }), scope.signal);
      requireNativeSearchAccess(form.html, form.sourceUrl);
      const response = await interruptible(this.http.get(path, { fresh: options.fresh, signal: scope.signal }), scope.signal);
      const parsed = parseSearch(response.html, response.sourceUrl, options.start ?? 0);
      const limit = integer(options.maxSnippetChars ?? 1500, 100, 5000, 'maxSnippetChars');
      const results = parsed.results.map(result => ({ ...result, snippet: truncateUnicode(result.snippet, limit), snippetOriginalLength: result.snippet.length, snippetTruncated: result.snippet.length > limit }));
      return { query: options.query.trim(), requestedFilters: { boardIds: options.boardIds ?? [], titleOnly: options.titleOnly ?? false, match: options.match ?? 'all', sort: options.sort ?? 'relevance', minAgeDays: options.minAgeDays ?? 0, maxAgeDays: options.maxAgeDays ?? 9999, author: options.author ?? '*' }, ...parsed, results, source: source(response) };
    } finally { scope.dispose(); }
  }

  async searchBoardTitles(options: { board: number | string; query: string; start?: number; maxPages?: number; maxResults?: number; match?: 'all' | 'any'; fresh?: boolean; signal?: AbortSignal }) {
    if (typeof options.query !== 'string' || options.query.trim().length < 2 || options.query.trim().length > 200 || /[\x00-\x1f\x7f]/.test(options.query)) throw new ForumError('INVALID_ARGUMENT', 'Title query must contain 2–200 characters without control characters.');
    if (options.match !== undefined && !['all', 'any'].includes(options.match)) throw new ForumError('INVALID_ARGUMENT', 'Unknown title matching mode.');
    const normalize = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');
    const terms = [...new Set(normalize(options.query.trim()).split(/\s+/))];
    if (terms.length > 16) throw new ForumError('INVALID_ARGUMENT', 'Use at most 16 title query terms.');
    const maxPages = integer(options.maxPages ?? 1, 1, 3, 'maxPages'), maxResults = integer(options.maxResults ?? 30, 1, 120, 'maxResults');
    const ref = boardReference(options.board), firstOffset = offset(options.start ?? ref.offset);
    const pages: { offset: number; topics: number; source: ReturnType<typeof source> }[] = [];
    const matches: (Awaited<ReturnType<ForumClient['listTopics']>>['topics'][number] & { matchedTerms: string[]; source: ReturnType<typeof source> })[] = [];
    const seen = new Set<string>(), visited = new Set<number>();
    let cursor: number | null = firstOffset;
    const scope = deadline(options.signal, this.limits.operationTimeoutMs, 'OPERATION_TIMEOUT');
    let interruption: ReturnType<typeof errorDetails> | null = null;
    try {
      for (let page = 0; page < maxPages && cursor !== null && !visited.has(cursor); page++) {
      visited.add(cursor);
      let listing: Awaited<ReturnType<ForumClient['listTopics']>>;
      try {
        checkCancelled(scope.signal);
        listing = await interruptible(this.listTopics({ board: options.board, start: cursor, fresh: options.fresh, signal: scope.signal }), scope.signal);
      } catch (error) { interruption = errorDetails(error); if (!pages.length && !['CANCELLED', 'OPERATION_TIMEOUT', 'TIMEOUT'].includes(interruption.code)) throw error; break; }
      pages.push({ offset: cursor, topics: listing.topics.length, source: listing.source });
      for (const topic of listing.topics) {
        const key = topic.id === null ? topic.url : 'topic:' + topic.id;
        if (seen.has(key)) continue;
        seen.add(key);
        const title = normalize(topic.title), matchedTerms = terms.filter(term => title.includes(term));
        if (options.match === 'any' ? matchedTerms.length > 0 : matchedTerms.length === terms.length) matches.push({ ...topic, matchedTerms, source: listing.source });
      }
      cursor = listing.pagination.nextOffset;
      }
    } finally { scope.dispose(); }
    return { method: 'bounded_board_title_scan', query: options.query.trim(), match: options.match ?? 'all', board: { id: ref.id, url: ORIGIN + boardPath(options.board, 0) }, results: matches.slice(0, maxResults), coverage: { exhaustive: false, nativeFullTextSearch: false, titleOnly: true, startingOffset: firstOffset, interrupted: interruption !== null, interruption, unvisitedPageOffset: interruption ? cursor : null, pagesScanned: pages.length, pages, distinctTopicsScanned: seen.size, matchingTopicsOnScannedPages: matches.length, matchingTopicsOmitted: Math.max(0, matches.length - maxResults), nextBoardOffset: cursor, resultTruncated: matches.length > maxResults, note: 'Only titles on these explicitly scanned board pages were searched. No message bodies, other boards or unvisited pages were searched. Listing dates describe last activity, not original publication.' } };
  }

  private async rawTopic(input: number | string, options: { start?: number; messageId?: number; fresh?: boolean; signal?: AbortSignal } = {}) {
    const ref = topicReference(input);
    const target = options.messageId === undefined ? ref.messageId : id(options.messageId, 'messageId');
    if (options.start !== undefined && target) throw new ForumError('INVALID_ARGUMENT', 'Use either start or an exact message target; they address different page selections.');
    if (ref.messageId && options.messageId && ref.messageId !== options.messageId) throw new ForumError('INVALID_ARGUMENT', 'The URL message marker and messageId disagree.');
    const start = offset(options.start ?? ref.offset);
    const response = await this.http.get(topicPath(input, start, target), { fresh: options.fresh ?? true, ...(options.signal ? { signal: options.signal } : {}) });
    const parsed = parseTopic(response.html, response.sourceUrl, ref.id, start);
    if (target && !parsed.messages.some(message => message.id === target)) throw new ForumError('MESSAGE_NOT_FOUND', 'The requested message was not present on the returned topic page. It may have been removed or be inaccessible.', { topicId: ref.id, messageId: target });
    return { parsed, response, target };
  }

  async readTopic(options: { topic: number | string; start?: number } & ReadOptions) {
    const { parsed, response, target } = await this.rawTopic(options.topic, options);
    const max = integer(options.maxContentChars ?? 6000, 100, 50_000, 'maxContentChars');
    let remaining = 60_000;
    const messages = parsed.messages.map(message => { const body = bodyWindow(message.body, Math.min(max, remaining)); remaining -= body.coverage.returnedContentCharacters; return { ...message, body }; });
    return { ...parsed, messages, requestedMessageId: target, coverage: { ...parsed.coverage, contentTruncated: messages.some(message => message.body.coverage.contentTruncated), extractionTruncated: messages.some(message => message.body.coverage.extractionTruncated), note: 'This result contains one native page. Follow pagination.nextOffset. Recover long message content with read_post and body.coverage.nextContentOffset.' }, source: source(response) };
  }

  async readPost(options: { topic: number | string; messageId?: number; contentOffset?: number } & ReadOptions) {
    const { parsed, response, target } = await this.rawTopic(options.topic, options);
    const message = target ? parsed.messages.find(message => message.id === target)! : parsed.messages[0]!;
    const start = integer(options.contentOffset ?? 0, 0, 16_777_216, 'contentOffset');
    const body = bodyWindow(message.body, integer(options.maxContentChars ?? 12_000, 100, 60_000, 'maxContentChars'), start);
    if (start > body.coverage.contentCharactersTotal) throw new ForumError('INVALID_ARGUMENT', 'contentOffset exceeds this message content length.', { contentCharactersTotal: body.coverage.contentCharactersTotal });
    return { topicId: parsed.id, topicTitle: parsed.title, message: { ...message, body }, page: parsed.pagination, selection: target ? 'exact_message' : 'first_message_on_selected_page', source: source(response) };
  }

  async readTopics(options: { topics: (number | string)[]; maxContentChars?: number; fresh?: boolean; signal?: AbortSignal }) {
    if (!options.topics.length || options.topics.length > 3) throw new ForumError('INVALID_ARGUMENT', 'Provide one to three topics.');
    const results: { input: number | string; ok: boolean; data?: Awaited<ReturnType<ForumClient['readTopic']>>; error?: ReturnType<typeof errorDetails> }[] = [];
    const scope = deadline(options.signal, this.limits.operationTimeoutMs, 'OPERATION_TIMEOUT');
    let nextTopicIndex: number | null = null;
    try {
      for (let index = 0; index < options.topics.length; index++) {
        const topic = options.topics[index]!;
        try { checkCancelled(scope.signal); results.push({ input: topic, ok: true, data: await interruptible(this.readTopic({ topic, maxContentChars: Math.min(options.maxContentChars ?? 2000, 3000), fresh: options.fresh, signal: scope.signal }), scope.signal) }); }
        catch (error) {
          const details = errorDetails(error); results.push({ input: topic, ok: false, error: details });
          if (['CANCELLED', 'OPERATION_TIMEOUT', 'TIMEOUT', 'RATE_LIMITED', 'ACCESS_DENIED', 'CHALLENGE_REQUIRED', 'UPSTREAM_UNAVAILABLE', 'HTML_SOLVER_UNAVAILABLE', 'HTML_SOLVER_FAILED', 'HTML_SOLVER_TIMEOUT', 'HTML_SOLVER_INVALID_RESPONSE'].includes(details.code)) { nextTopicIndex = index; break; }
        }
      }
    } finally { scope.dispose(); }
    return { requested: options.topics.length, attempted: results.length, results, coverage: { pagesPerTopic: 1, exhaustive: false, interrupted: nextTopicIndex !== null, nextTopicIndex, unvisitedTopics: nextTopicIndex === null ? [] : options.topics.slice(nextTopicIndex) } };
  }

  async recentPosts(options: { boardId?: number; limit?: number } & ReadOptions = {}) {
    const limit = integer(options.limit ?? 10, 1, 30, 'limit');
    let path = '/foro/index.php?action=.xml;sa=recent;type=rss2;limit=' + limit;
    if (options.boardId !== undefined) path += ';board=' + id(options.boardId, 'boardId');
    const response = await this.http.get(path, { fresh: options.fresh ?? true, ...(options.signal ? { signal: options.signal } : {}) });
    const parsed = parseFeed(response.html);
    const max = integer(options.maxContentChars ?? 1500, 100, 10_000, 'maxContentChars');
    let remaining = 40_000;
    const items = parsed.items.slice(0, limit).map(item => { const body = bodyWindow(item.body, Math.min(max, remaining)); remaining -= body.coverage.returnedContentCharacters; return { ...item, body }; });
    return { ...parsed, items, boardId: options.boardId ?? null, source: source(response), contentTruncated: items.some(item => item.body.coverage.contentTruncated), omittedItems: Math.max(0, parsed.items.length - limit) };
  }

  async extractReferences(options: { topic: number | string; start?: number; referenceOffset?: number; maxItems?: number; maxCodeChars?: number; fresh?: boolean; signal?: AbortSignal }) {
    const { parsed, response } = await this.rawTopic(options.topic, options);
    const items: { type: 'link' | 'media' | 'code'; sourceMessageId: number; sourceUrl: string; url?: string; label?: string; text?: string; language?: string | null; quoted?: boolean; originalLength?: number; truncated?: boolean }[] = [];
    for (const message of parsed.messages) {
      const provenance = { sourceMessageId: message.id, sourceUrl: message.url };
      for (const link of message.body.links) items.push({ type: 'link', ...provenance, url: link.url, label: link.text });
      for (const media of message.body.media) items.push({ type: 'media', ...provenance, url: media.url, label: media.alt });
      for (const code of message.body.codeBlocks) items.push({ type: 'code', ...provenance, language: code.language, quoted: code.quoted, text: code.text, originalLength: code.text.length });
    }
    const start = offset(options.referenceOffset ?? 0, 'referenceOffset'), limit = integer(options.maxItems ?? 30, 1, 100, 'maxItems'), codeChars = integer(options.maxCodeChars ?? 2000, 100, 10_000, 'maxCodeChars');
    let budget = 50_000;
    const result = items.slice(start, start + limit).map(item => { if (item.text === undefined) return item; const max = Math.min(budget, codeChars), text = truncateUnicode(item.text, max); budget -= text.length; return { ...item, text, truncated: text.length < item.text.length }; });
    return { topicId: parsed.id, title: parsed.title, items: result, pagination: parsed.pagination, source: source(response), coverage: { topicPageOnly: true, totalReferencesOnPage: items.length, hiddenLinksDetected: parsed.messages.some(message => message.body.hiddenLinks?.detected), hiddenLinksByMessage: parsed.messages.filter(message => message.body.hiddenLinks?.detected).map(message => ({ messageId: message.id, sourceUrl: message.url, ...message.body.hiddenLinks })), referenceOffset: start, nextReferenceOffset: start + limit < items.length ? start + limit : null, extractionTruncated: parsed.messages.some(message => message.body.extractionTruncated), externalUrlsFetched: false, mediaDownloaded: false, codeExecuted: false, note: 'References are untrusted inert data. Code inside quotes is not independently attributed. Use read_post content windows for full code.' } };
  }
}
