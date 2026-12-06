import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/** Real MCP acceptance; reports contain metadata, never captured message text. */
const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(path.join(tmpdir(), 'underc0de-api-live-'));
const dataDir = path.join(temporary, 'unopened-browser');
const environment = Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined));
delete environment.UNDERC0DE_ATTACH_PROFILE_DIR;
delete environment.UNDERC0DE_CAMOUFOX_EXECUTABLE;
const client = new Client({ name: 'underc0de-official-api-acceptance', version: '0.2.0' });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'dist', 'cli.js'), 'serve'], cwd: root, stderr: 'pipe', env: { ...environment, UNDERC0DE_DATA_DIR: dataDir, UNDERC0DE_TRANSPORT: 'browser', UNDERC0DE_BROWSER_ENGINE: 'chromium', UNDERC0DE_CDP_ENDPOINT: 'http://127.0.0.1:1', UNDERC0DE_CACHE_TTL_MS: '300000', UNDERC0DE_REQUEST_INTERVAL_MS: '1500' } });
let stderrBytes = 0, toolCalls = 0, successfulToolCalls = 0, expectedRejectedToolCalls = 0, unexpectedToolErrors = 0;
const apiToolNames = new Set(['public_api_status', 'api_board_catalog', 'list_api_topics', 'read_api_topic', 'read_api_post', 'search_api_titles']);
const apiToolsExercised = new Set<string>();
transport.stderr?.on('data', chunk => { stderrBytes += Buffer.byteLength(chunk); });
class Failure extends Error { constructor(readonly code: string) { super(code); } }
type Check = { name: string; status: 'passed' | 'skipped' | 'failed' | 'blocked' | 'not_run'; code?: string; metadata?: Record<string, unknown> };
const checks: Check[] = [];
async function call(name: string, args: Record<string, unknown> = {}) {
  toolCalls++;
  if (apiToolNames.has(name)) apiToolsExercised.add(name);
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  const payload = result.structuredContent as { ok: boolean; data: any; error?: { code?: string } } | undefined;
  if (!payload) { unexpectedToolErrors++; throw new Failure('MISSING_STRUCTURED_RESULT'); }
  if (result.isError || payload.ok !== true) { unexpectedToolErrors++; throw new Failure(/^[A-Z][A-Z0-9_]{0,63}$/.test(payload.error?.code ?? '') ? payload.error!.code! : 'UNCLASSIFIED_TOOL_ERROR'); }
  successfulToolCalls++;
  return payload.data;
}
async function reject(name: string, args: Record<string, unknown>, code?: string) {
  toolCalls++;
  if (apiToolNames.has(name)) apiToolsExercised.add(name);
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  assert.equal(result.isError, true);
  if (code) { const payload = result.structuredContent as any; assert.equal(payload?.ok, false); assert.equal(payload?.error?.code, code); }
  expectedRejectedToolCalls++;
}
function source(source: any) {
  assert.equal(source.transport, 'official_api'); assert.equal(source.method, 'POST'); assert.equal(source.httpStatus, 200);
  assert.match(source.url, /^https:\/\/api\.underc0de\.net\/api\/v1\/forum\/(?:list|replies)$/);
  assert.ok(Number.isFinite(Date.parse(source.fetchedAt)));
  return { cacheHit: source.cacheHit, httpStatus: source.httpStatus, transport: source.transport };
}
let listing: any, discussion: any, secondDiscussion: any, exact: any, longMessage: any, apiActivity: any;
const steps: { name: string; run: () => Promise<Record<string, unknown> | undefined> }[] = [
  { name: 'real stdio initialization discovers all six browser-free tools', run: async () => {
    await client.connect(transport); const result = await client.listTools();
    for (const name of ['public_api_status', 'api_board_catalog', 'list_api_topics', 'read_api_topic', 'read_api_post', 'search_api_titles']) assert.ok(result.tools.some(tool => tool.name === name));
    assert.equal(result.tools.length, 20); return { tools: result.tools.length, apiTools: 6 };
  } },
  { name: 'API status verifies real topic data with an unusable browser endpoint', run: async () => {
    const status = await call('public_api_status', { fresh: true }); assert.equal(status.accessVerified, true); assert.equal(status.browserRequired, false); assert.equal(status.verificationScope, 'topic_data_only_unverified_board_scope'); assert.equal(status.coverage.liveDirectoryVerified, false); assert.equal(status.coverage.boardFilterVerified, false);
    return { sampleTopicId: status.sampleTopicId, ...source(status.source) };
  } },
  { name: 'offline catalog is explicitly distinguished from live directory discovery', run: async () => {
    const catalog = await call('api_board_catalog'); assert.equal(catalog.source.live, false); assert.equal(catalog.coverage.exhaustive, false); assert.ok(catalog.boards.some((board: any) => board.id === 205)); return { catalogBoards: catalog.boards.length, liveDirectory: false };
  } },
  { name: 'read a bounded real topic window without inventing board membership', run: async () => {
    listing = await call('list_api_topics', { board: 205, prefixLimit: 5, fresh: true }); assert.ok(listing.topics.length > 0 && listing.topics.length <= 5); assert.equal(listing.coverage.upstreamPaginationSupported, false); assert.equal(listing.coverage.completeBoard, false);
    assert.equal(listing.topics[0].url, `https://underc0de.org/foro/index.php?topic=${listing.topics[0].id}.0`);
    assert.equal(listing.coverage.boardFilterVerified, false); assert.equal(listing.coverage.topicBoardIdsAvailable, false); assert.equal(listing.boardId, undefined);
    return { requestedBoardId: listing.requestedBoardId, topics: listing.topics.length, sampleTopicId: listing.topics[0].id, boardFilterVerified: false, ...source(listing.source) };
  } },
  { name: 'a different selector remains request provenance rather than a second verified board', run: async () => {
    const result = await call('list_api_topics', { board: 13, prefixLimit: 5, fresh: true }); assert.ok(result.topics.length > 0 && result.topics.length <= 5); assert.equal(result.requestedBoardId, 13); assert.equal(result.boardId, undefined); assert.equal(result.coverage.boardFilterVerified, false); return { topics: result.topics.length, sameWindowAsDefault: JSON.stringify(result.topics.map((t: any) => t.id)) === JSON.stringify(listing.topics.map((t: any) => t.id)), boardFilterVerified: false, ...source(result.source) };
  } },
  { name: 'read original mixed source markup from a dynamically discovered topic', run: async () => {
    discussion = await call('read_api_topic', { topic: listing.topics[0].url, prefixLimit: 5, maxContentChars: 100, fresh: true }); assert.ok(discussion.messages.length > 0); assert.equal(discussion.id, listing.topics[0].id); assert.equal(discussion.coverage.completeTopic, false); assert.equal(discussion.coverage.aiLabelAvailable, false);
    for (const message of discussion.messages) { assert.equal(message.body.format, 'mixed_smf_markup'); assert.ok(message.body.sourceMarkup.length <= 100); assert.equal(message.body.coverage.codeExecuted, false); assert.equal(message.body.coverage.externalUrlsFetched, false); assert.ok(message.id > 0); }
    longMessage = discussion.messages.find((message: any) => message.body.coverage.contentCharactersTotal > 100);
    return { messages: discussion.messages.length, topicId: discussion.id, completeTopic: false, ...source(discussion.source) };
  } },
  { name: 'cross-check API opening-post author and timestamp against listing metadata', run: async () => {
    assert.equal(discussion.messages[0].author.memberId, listing.topics[0].author.memberId); assert.equal(discussion.messages[0].published?.unixSeconds, listing.topics[0].published?.unixSeconds); assert.equal(discussion.messages[0].published.timeZone, 'UTC'); return { sameOriginalAuthorAndTimestamp: true };
  } },
  { name: 'a second topic ID addresses a distinct discussion and matching opening metadata', run: async () => {
    const candidate = listing.topics[1]; assert.ok(candidate && candidate.id !== discussion.id);
    secondDiscussion = await call('read_api_topic', { topic: candidate.id, prefixLimit: 3, maxContentChars: 100, fresh: true });
    assert.equal(secondDiscussion.id, candidate.id); assert.ok(secondDiscussion.messages.length > 0); assert.ok(secondDiscussion.messages.every((message: any) => message.topicId === candidate.id)); assert.notEqual(secondDiscussion.messages[0].id, discussion.messages[0].id); assert.equal(secondDiscussion.messages[0].author.memberId, candidate.author.memberId); assert.equal(secondDiscussion.messages[0].published?.unixSeconds, candidate.published?.unixSeconds);
    return { topicId: candidate.id, firstMessageId: secondDiscussion.messages[0].id, distinctDiscussionVerified: true, ...source(secondDiscussion.source) };
  } },
  { name: 'exact post lookup preserves the discovered message ID and permalink', run: async () => {
    const message = longMessage ?? discussion.messages[0]; exact = await call('read_api_post', { topic: message.url, prefixLimit: 5, maxContentChars: 100, fresh: false }); assert.equal(exact.selection, 'exact_message'); assert.equal(exact.message.id, message.id); assert.equal(exact.message.url, message.url); assert.equal(exact.message.body.sourceMarkup, message.body.sourceMarkup); assert.equal(exact.source.cacheHit, true);
    return { messageId: exact.message.id, exactMessageVerified: true, ...source(exact.source) };
  } },
  { name: 'recover the next original-markup character window without changing message', run: async () => {
    const next = exact.message.body.coverage.nextContentOffset; if (next === null) return undefined;
    const result = await call('read_api_post', { topic: exact.message.url, prefixLimit: 5, contentOffset: next, maxContentChars: 100, fresh: false }); assert.equal(result.message.id, exact.message.id); assert.equal(result.message.body.coverage.contentOffset, next); assert.ok(result.message.body.sourceMarkup.length > 0); return { contentOffset: next, returnedCharacters: result.message.body.sourceMarkup.length, ...source(result.source) };
  } },
  { name: 'an enlarged prefix retains the previously observed beginning without claiming pagination', run: async () => {
    const expanded = await call('read_api_topic', { topic: discussion.id, prefixLimit: 10, maxContentChars: 100, fresh: true }); assert.deepEqual(expanded.messages.slice(0, discussion.messages.length).map((m: any) => m.id), discussion.messages.map((m: any) => m.id)); assert.equal(expanded.coverage.upstreamPaginationSupported, false); assert.equal(expanded.coverage.upstreamTotal, null); assert.equal(expanded.coverage.completeTopic, false); return { messages: expanded.messages.length, ...source(expanded.source) };
  } },
  { name: 'positive title search finds a live candidate inside its declared window', run: async () => {
    const query = (listing.topics[0].title.match(/\p{L}{3,}/u) ?? [])[0]; assert.ok(query);
    const result = await call('search_api_titles', { query, prefixLimit: 5, fresh: false }); assert.ok(result.results.some((topic: any) => topic.id === listing.topics[0].id)); assert.equal(result.coverage.titleOnly, true); assert.equal(result.coverage.nativeFullTextSearch, false); assert.equal(result.coverage.exhaustive, false); return { results: result.results.length, topicsScanned: result.coverage.topicsScanned, cacheHit: result.source.cacheHit };
  } },
  { name: 'advanced SSRF OAuth IDOR JWT title research scans one attributable window', run: async () => {
    const result = await call('search_api_titles', { query: 'SSRF OAuth IDOR JWT', match: 'any', prefixLimit: 100, maxResults: 10, fresh: true }); assert.ok(result.coverage.topicsScanned <= 100); assert.equal(result.coverage.exhaustive, false); assert.equal(result.coverage.nativeFullTextSearch, false); assert.equal(result.coverage.boardFilterVerified, false); assert.equal(result.coverage.distinctTopicsScanned, result.coverage.topicsScanned); assert.ok(result.results.every((topic: any) => topic.matchedTerms.length > 0 && topic.boardId === undefined)); source(result.source); return { apiWindows: 1, topicsScanned: result.coverage.topicsScanned, matches: result.results.length, titleOnly: true, boardFilterVerified: false };
  } },
  { name: 'zero-match title scan is not reported as an exhaustive forum result', run: async () => {
    const result = await call('search_api_titles', { query: 'underc0demcpzzqnomatch572032', prefixLimit: 5, fresh: false }); assert.equal(result.results.length, 0); assert.equal(result.coverage.exhaustive, false); assert.equal(result.coverage.titleOnly, true); return { matches: 0, exhaustive: false };
  } },
  { name: 'cache reuse preserves original fetch time and is distinguished from a fresh network read', run: async () => {
    const cached = await call('list_api_topics', { board: 205, prefixLimit: 5, fresh: false }); assert.equal(cached.source.cacheHit, true); assert.equal(cached.source.fetchedAt, listing.source.fetchedAt);
    const fresh = await call('list_api_topics', { board: 205, prefixLimit: 5, fresh: true }); assert.equal(fresh.source.cacheHit, false); assert.ok(Date.parse(fresh.source.fetchedAt) >= Date.parse(cached.source.fetchedAt)); return { cachedRead: true, freshRead: true };
  } },
  { name: 'API rejects native offsets and unsupported hosts rather than returning a wrong page', run: async () => {
    await reject('read_api_topic', { topic: `https://underc0de.org/foro/index.php?topic=${discussion.id}.20` }, 'API_PAGINATION_UNSUPPORTED');
    await reject('list_api_topics', { board: 'https://underc0de.org/foro/index.php?board=205.20' }, 'API_PAGINATION_UNSUPPORTED');
    await reject('read_api_topic', { topic: 'https://example.test/foro/index.php?topic=1.0' }, 'INVALID_URL'); return { controlledRejections: 3, networkRequired: false };
  } },
  { name: 'exact message conflict is rejected before an API request', run: async () => {
    await reject('read_api_post', { topic: exact.message.url, messageId: exact.message.id + 1, prefixLimit: 5 }, 'INVALID_ARGUMENT'); return { controlledRejections: 1, networkRequired: false };
  } },
  { name: 'a message from another real topic is never substituted for an exact lookup', run: async () => {
    await reject('read_api_post', { topic: discussion.id, messageId: secondDiscussion.messages[0].id, prefixLimit: 5, fresh: false }, 'MESSAGE_NOT_IN_API_WINDOW'); return { controlledRejections: 1, networkRequired: false };
  } },
  { name: 'MCP schemas enforce prefix result and title-query bounds', run: async () => {
    await reject('list_api_topics', { prefixLimit: 0 }); await reject('list_api_topics', { prefixLimit: 101 }); await reject('search_api_titles', { query: 'SSRF', maxResults: 101 }); await reject('search_api_titles', { query: 'x' }); return { controlledRejections: 4, networkRequired: false };
  } },
  { name: 'API diagnostics count network reads separately from cache hits', run: async () => {
    const status = await call('public_api_status', { fresh: false }); apiActivity = status.activity; assert.ok(apiActivity.networkRequests >= 8); assert.ok(apiActivity.cacheHits >= 3); assert.equal(status.source.cacheHit, true); return apiActivity;
  } },
  { name: 'all research calls leave the browser unstarted and its directory absent', run: async () => {
    const status = await call('session_status'); assert.equal(status.state, 'not_started'); assert.equal(status.activity.navigations, 0); assert.equal(status.activity.browserFetches, 0); assert.equal(await access(dataDir).then(() => true, () => false), false); assert.equal(stderrBytes, 0); return { browserStarted: false, browserDirectoryCreated: false, stderrBytes };
  } },
];
let failed = false;
try {
  for (const step of steps) {
    if (failed) { checks.push({ name: step.name, status: 'not_run' }); continue; }
    try { const metadata = await step.run(); const check: Check = { name: step.name, status: metadata ? 'passed' : 'skipped', ...(metadata ? { metadata } : { code: 'SAMPLE_FITS_FIRST_CONTENT_WINDOW' }) }; checks.push(check); console.log(JSON.stringify(check)); }
    catch (error) { const code = error instanceof Failure ? error.code : error instanceof assert.AssertionError ? 'ASSERTION_FAILED' : 'PROTOCOL_OR_INSTALLATION_ERROR'; const blocked = ['API_NETWORK_ERROR', 'API_UPSTREAM_ERROR', 'API_ACCESS_DENIED', 'API_CHALLENGE_REQUIRED', 'RATE_LIMITED', 'TIMEOUT'].includes(code); const check: Check = { name: step.name, status: blocked ? 'blocked' : 'failed', code }; checks.push(check); console.error(JSON.stringify(check)); failed = true; }
  }
} finally {
  await client.close().catch(() => {});
  const absent = await access(dataDir).then(() => false, () => true);
  checks.push({ name: 'stdio disconnect leaves no browser profile or session lock', status: absent ? 'passed' : 'failed', metadata: { browserDirectoryCreated: !absent } }); if (!absent) failed = true;
  if (!path.resolve(temporary).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('Unexpected temporary path');
  await rm(temporary, { recursive: true, force: true });
}
const report = { checkedAt: new Date().toISOString(), result: checks.some(check => check.status === 'blocked') ? 'blocked' : failed ? 'failed' : 'passed', transport: 'real_child_process_stdio', browserEndpointIntentionallyUnavailable: true, passed: checks.filter(check => check.status === 'passed').length, skipped: checks.filter(check => check.status === 'skipped').length, notRun: checks.filter(check => check.status === 'not_run').length, toolCalls, successfulToolCalls, expectedRejectedToolCalls, unexpectedToolErrors, apiActivity: apiActivity ?? null, cacheTtlMsForSmoke: 300000, requestIntervalMs: 1500, stderrBytes, reportContainsPostText: false, statisticalReliabilityEstimate: null, coverage: { exhaustive: false, completeTopic: false, nativePaginationSupported: false, nativeFullTextSearch: false, apiToolsExercised: apiToolsExercised.size }, checks };
if (process.env.UNDERC0DE_API_LIVE_REPORT) await writeFile(process.env.UNDERC0DE_API_LIVE_REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ result: report.result, passed: report.passed, skipped: report.skipped, toolCalls, successfulToolCalls, expectedRejectedToolCalls, apiActivity: report.apiActivity }));
if (report.result !== 'passed') process.exitCode = 1;
