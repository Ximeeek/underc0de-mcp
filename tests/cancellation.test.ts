import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CancellableReads, deadline, pause } from '../src/cancellation.js';
import { loadConfig } from '../src/config.js';
import { ForumHttpClient, type HttpResult } from '../src/http.js';
import { ForumTransport } from '../src/transport.js';
import { HtmlSolverClient } from '../src/html-solver.js';
import { PublicForumApi } from '../src/public-api.js';
import { BrowserSession, resolveCdpEndpoint } from '../src/browser.js';
import { launchCamoufox } from '../src/camoufox.js';
import { readInBrowser } from '../src/browser-read.js';
import { ForumClient } from '../src/forum.js';
import { createServer } from '../src/server.js';

const config = (extra = {}) => ({ ...loadConfig({}), requestIntervalMs: 0, maxRetries: 0, timeoutMs: 1000, ...extra });
const html = '<title>Underc0de</title><div id="boardindex_table">Public board</div>';
const result = (path = '/foro/'): HttpResult => ({ html, sourceUrl: 'https://underc0de.org' + path, fetchedAt: new Date().toISOString(), cacheHit: false, encoding: 'utf-8' });
const response = () => new Response(html, { headers: { 'content-type': 'text/html' } });
const deferred = <T = void>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };
const fetcher = (callback: (_input: unknown, init?: RequestInit) => Promise<Response>) => callback as typeof fetch;

test('serialized reads remove cancelled queue entries without executing them and keep coalesced subscribers isolated', async () => {
  const reads = new CancellableReads<number>();
  const firstGate = deferred<number>(), entered = deferred();
  let cancelledExecutions = 0, activeSignal!: AbortSignal;
  const active = reads.get('active', undefined, 1000, async signal => { activeSignal = signal; entered.resolve(); return firstGate.promise; });
  await entered.promise;
  const cancel = new AbortController();
  const waiting = reads.get('waiting', cancel.signal, 1000, async () => { cancelledExecutions++; return 2; });
  const rejected = assert.rejects(waiting, { code: 'CANCELLED' });
  cancel.abort(); await rejected;
  assert.equal(reads.size, 1);
  const subscriber = new AbortController();
  const duplicate = reads.get('active', subscriber.signal, 1000, async () => { throw Error('must coalesce'); });
  const duplicateRejected = assert.rejects(duplicate, { code: 'CANCELLED' });
  subscriber.abort(); await duplicateRejected;
  assert.equal(activeSignal.aborted, false);
  firstGate.resolve(1); assert.equal(await active, 1);
  assert.equal(cancelledExecutions, 0);
  assert.equal(await reads.get('next', undefined, 1000, async () => 3), 3);
});

test('job deadlines begin on admission and late subscribers cannot extend the shared job lifetime', async () => {
  const reads = new CancellableReads<number>();
  const gate = deferred<number>();
  const active = reads.get('active', undefined, 1000, async () => gate.promise);
  let started = false;
  const waiting = reads.get('waiting', undefined, 25, async () => { started = true; return 1; });
  await assert.rejects(waiting, { code: 'TIMEOUT' });
  assert.equal(started, false);
  gate.resolve(1); await active;
  let signal!: AbortSignal;
  const first = reads.get('stalled', undefined, 45, async value => { signal = value; return new Promise<number>(() => {}); });
  const firstRejected = assert.rejects(first, { code: 'TIMEOUT' });
  await delay(25);
  const later = reads.get('stalled', undefined, 1000, async () => 999);
  await Promise.all([firstRejected, assert.rejects(later, { code: 'TIMEOUT' })]);
  assert.equal(signal.aborted, true); assert.equal(reads.size, 0);
});

test('a short composite deadline never expires a peer with a longer budget', async () => {
  const reads = new CancellableReads<number>();
  const short = deadline(undefined, 25), long = deadline(undefined, 150);
  const first = reads.get('same-path', short.signal, 200, async signal => { await pause(100, signal); return 1; });
  const rejected = assert.rejects(first, error => ['TIMEOUT', 'CANCELLED'].includes((error as any).code));
  await delay(5);
  const peer = reads.get('same-path', long.signal, 200, async signal => { await pause(10, signal); return 2; });
  await rejected; assert.equal(await peer, 2);
  short.dispose(); long.dispose();
});

test('HTTP cancellation aborts active fetches and bodies, releases queue capacity, and preserves coalesced copies', async () => {
  const started = deferred(), release = deferred<Response>();
  let signal!: AbortSignal, calls = 0;
  const http = new ForumHttpClient(config(), fetcher(async (_input, init) => { calls++; signal = init!.signal as AbortSignal; started.resolve(); return release.promise; }));
  const cancel = new AbortController();
  const first = http.get('/foro/', { signal: cancel.signal });
  const other = http.get('/foro/');
  await started.promise;
  const rejected = assert.rejects(first, { code: 'CANCELLED' }); cancel.abort(); await rejected;
  assert.equal(signal.aborted, false);
  release.resolve(response()); const surviving = await other;
  assert.equal(calls, 1); assert.equal(surviving.html, html);

  let bodyCancelled = false;
  const bodyStarted = deferred();
  const streamed = new ForumHttpClient(config(), fetcher(async () => { bodyStarted.resolve(); return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(html)); }, cancel() { bodyCancelled = true; } }), { headers: { 'content-type': 'text/html' } }); }));
  const stop = new AbortController(), read = streamed.get('/foro/', { signal: stop.signal });
  const aborted = assert.rejects(read, { code: 'CANCELLED' });
  await bodyStarted.promise; await delay(0); stop.abort(); await aborted;
  assert.equal(bodyCancelled, true); assert.equal(streamed.status().inFlightRequests, 0);
});

test('HTTP total deadline includes retry backoff and prevents another fetch after expiry', async () => {
  let calls = 0;
  const http = new ForumHttpClient(config({ timeoutMs: 30, maxRetries: 3 }), fetcher(async () => { calls++; throw Error('network fixture'); }));
  await assert.rejects(http.get('/foro/'), { code: 'TIMEOUT' });
  assert.equal(calls, 1);
});

test('cancelled solver requests abort fetch and late ignored-abort responses are cancelled before reading', async () => {
  const entered = deferred(), release = deferred<Response>(); let signal!: AbortSignal, bodyCancelled = false;
  const solver = new HtmlSolverClient(config({ htmlSolverUrl: 'http://127.0.0.1:8191', htmlSolverTimeoutMs: 1000 }), fetcher(async (_input, init) => { signal = init!.signal as AbortSignal; entered.resolve(); return release.promise; }));
  const stop = new AbortController(), read = solver.get('/foro/', { signal: stop.signal });
  const aborted = assert.rejects(read, { code: 'CANCELLED' }); await entered.promise; stop.abort(); await aborted;
  assert.equal(signal.aborted, true); assert.equal(solver.status().pendingReads, 0);
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(Uint8Array.of(123)); }, cancel() { bodyCancelled = true; } });
  release.resolve(new Response(body, { headers: { 'content-type': 'application/json' } }));
  await delay(0); assert.equal(bodyCancelled, true); assert.equal(body.locked, false); await solver.close();
});

test('official API cancellation aborts active fetch, cancels late bodies, and removes queued API requests', async () => {
  const entered = deferred(), release = deferred<Response>(); let signal!: AbortSignal, calls = 0, bodyCancelled = false;
  const api = new PublicForumApi(config(), fetcher(async (_input, init) => { calls++; signal = init!.signal as AbortSignal; entered.resolve(); return release.promise; }));
  const stop = new AbortController(), read = api.status(true, stop.signal);
  const aborted = assert.rejects(read, { code: 'CANCELLED' }); await entered.promise;
  const queuedStop = new AbortController(), queued = api.listTopics({ prefixLimit: 2, signal: queuedStop.signal });
  const queuedRejected = assert.rejects(queued, { code: 'CANCELLED' }); queuedStop.abort(); await queuedRejected;
  stop.abort(); await aborted; assert.equal(signal.aborted, true);
  release.resolve(new Response(new ReadableStream({ cancel() { bodyCancelled = true; } }), { headers: { 'content-type': 'application/json' } }));
  await delay(0); assert.equal(bodyCancelled, true); assert.equal(calls, 1); await api.close();
});

test('SDK cancellation is forwarded through registered status and option-based handlers into real transport I/O', async () => {
  for (const name of ['forum_status', 'list_boards', 'public_api_status']) {
    const entered = deferred(); let signal!: AbortSignal;
    const stalled = fetcher(async (_input, init) => { signal = init!.signal as AbortSignal; entered.resolve(); return new Promise<Response>(() => {}); });
    const http = new ForumHttpClient(config(), stalled), api = new PublicForumApi(config(), stalled);
    const transport = new ForumTransport(config({ transport: 'http' as const }), { http });
    const { server } = createServer(config(), { http, transport, api });
    const client = new Client({ name: 'cancellation-regression', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
    const cancel = new AbortController();
    const call = client.callTool({ name, arguments: {} }, undefined, { signal: cancel.signal });
    const rejected = assert.rejects(call); await entered.promise; cancel.abort(); await rejected;
    for (let turn = 0; turn < 20 && !signal.aborted; turn++) await delay(1);
    assert.equal(signal.aborted, true, name + ' must cancel actual fetch');
    assert.equal(http.status().inFlightRequests, 0);
    await client.close(); await server.close();
  }
});

test('a slow three-page solver composition returns accumulated pages with exact retry offset under one deadline', async () => {
  let calls = 0, lastSolverBudget = Infinity;
  const solver = new HtmlSolverClient(config({ htmlSolverUrl: 'http://127.0.0.1:8191', htmlSolverTimeoutMs: 1000 }), fetcher(async (_input, init) => {
    calls++; lastSolverBudget = JSON.parse(String(init!.body)).maxTimeout;
    await pause(180, init!.signal as AbortSignal);
    return new Response(JSON.stringify({ status: 'ok', solution: { response: html, url: 'https://underc0de.org/foro/', status: 200 } }), { headers: { 'content-type': 'application/json' } });
  }));
  const transport = new ForumTransport(config({ transport: 'solver' as const, htmlSolverUrl: 'http://127.0.0.1:8191' }), { solver });
  const forum = new ForumClient(transport, { operationTimeoutMs: 300 });
  forum.listTopics = async options => { const value = await transport.get('/foro/index.php?board=205.' + (options.start ?? 0), { fresh: true, signal: options.signal }); return { topics: [{ id: options.start ?? 0, title: 'XSS', url: 'https://underc0de.org/foro/', lastPost: {} }], source: value, pagination: { nextOffset: (options.start ?? 0) + 40 } } as any; };
  const before = Date.now(), result = await forum.searchBoardTitles({ board: 205, query: 'xss', maxPages: 3 });
  assert.equal(result.coverage.pagesScanned, 1); assert.equal(result.coverage.nextBoardOffset, 40); assert.equal(result.coverage.unvisitedPageOffset, 40);
  assert.equal(result.coverage.interrupted, true); assert.match(result.coverage.interruption!.code, /TIMEOUT/);
  assert.equal(calls, 2); assert.ok(lastSolverBudget <= 140, 'solver must receive remaining aggregate budget'); assert.ok(Date.now() - before < 500);
  await transport.close();
});

test('verified native search form and results share one operation deadline', async () => {
  let calls = 0, signal!: AbortSignal;
  const forum = new ForumClient({ get: async (path, options) => { calls++; signal = options!.signal!; await pause(30, signal); return { ...result(path), html: '<form action="https://underc0de.org/foro/index.php?action=search2"><input name="search"></form>' }; }, status: () => ({}) }, { operationTimeoutMs: 45 });
  await assert.rejects(forum.search({ query: 'XSS' }), { code: 'OPERATION_TIMEOUT' });
  assert.equal(calls, 2); assert.equal(signal.aborted, true);
});

test('topic batches preserve completed evidence and explicitly identify the timed-out topic to retry', async () => {
  const forum = new ForumClient({ get: async () => result(), status: () => ({}) }, { operationTimeoutMs: 45 });
  forum.readTopic = async options => { await pause(30, options.signal); return { fixture: options.topic } as any; };
  const result = await forum.readTopics({ topics: [1, 2, 3] });
  assert.equal(result.results[0]!.ok, true); assert.equal(result.results[1]!.error!.code, 'OPERATION_TIMEOUT');
  assert.equal(result.coverage.nextTopicIndex, 1); assert.deepEqual(result.coverage.unvisitedTopics, [2, 3]);
});

test('browser in-page cancellation aborts the evaluated fetch and body without closing its tab', async () => {
  let signal!: AbortSignal, bodyCancelled = false; const entered = deferred();
  const context = { fetch: async (_input: unknown, init: RequestInit) => { signal = init.signal as AbortSignal; entered.resolve(); const value = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(html)); }, cancel() { bodyCancelled = true; } }), { headers: { 'content-type': 'text/html' } }); Object.defineProperty(value, 'url', { value: 'https://underc0de.org/foro/' }); return value; }, location: { origin: 'https://underc0de.org' }, URL, Map, AbortController, TextDecoder, Uint8Array, Date, setTimeout, clearTimeout };
  const page = { url: () => 'https://underc0de.org/foro/', evaluate: async (fn: Function, argument: unknown) => runInNewContext('(' + fn.toString() + ')(argument)', Object.assign(context, { argument })) } as unknown as Page;
  const stop = new AbortController(), read = readInBrowser(page, '/foro/', 1000, true, 65536, stop.signal);
  const rejected = assert.rejects(read, { code: 'CANCELLED' }); await entered.promise; await delay(0); stop.abort(); await rejected; await delay(0);
  assert.equal(signal.aborted, true); assert.equal(bodyCancelled, true);
});

test('CDP discovery cancellation aborts its request and discards an ignored-abort late body', async () => {
  const entered = deferred(), release = deferred<Response>(); let signal!: AbortSignal, cancelled = false;
  const stop = new AbortController();
  const read = resolveCdpEndpoint('http://127.0.0.1:9222', 1000, fetcher(async (_input, init) => { signal = init!.signal as AbortSignal; entered.resolve(); return release.promise; }), stop.signal);
  const rejected = assert.rejects(read, { code: 'CANCELLED' }); await entered.promise; stop.abort(); await rejected;
  assert.equal(signal.aborted, true);
  release.resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-type': 'application/json' } })); await delay(0); assert.equal(cancelled, true);
});

test('cancelling a newly launched incomplete browser stops its process even with keepBrowserAlive enabled', async () => {
  const launched = deferred(); let kills = 0;
  const child = Object.assign(new EventEmitter(), { exitCode: null, kill() { kills++; this.exitCode = 0 as any; return true; }, unref() {} });
  const browser = new BrowserSession(config({ keepBrowserAlive: true }), { locateExecutable: () => 'fixture-browser', launch: (() => { launched.resolve(); return child; }) as any });
  Object.assign(browser, { lock: async () => {}, unlock: async () => {}, connect: async () => undefined });
  const stop = new AbortController(), opening = browser.openSession(stop.signal);
  const rejected = assert.rejects(opening, { code: 'CANCELLED' }); await launched.promise; stop.abort(); await rejected;
  await browser.close(); assert.equal(kills, 1);
});

test('late stop-loading cleanup from a cancelled navigation never stops the following read', async () => {
  const firstStarted = deferred(), nextStarted = deferred(), cdpGate = deferred<any>(), nextGate = deferred();
  let calls = 0, stopCalls = 0, currentUrl = 'https://underc0de.org/foro/';
  const page = {
    url: () => currentUrl, isClosed: () => false,
    route: async () => {}, unroute: async () => {},
    context: () => ({ newCDPSession: () => cdpGate.promise }),
    goto: async (url: string) => { currentUrl = url; calls++; if (calls === 1) { firstStarted.resolve(); return new Promise<null>(() => {}); } nextStarted.resolve(); await nextGate.promise; return null; },
  } as unknown as Page;
  const browser = new BrowserSession(config());
  Object.assign(browser, {
    start: async () => page,
    document: (p: Page, url: string, _fresh: boolean, signal: AbortSignal) => (browser as any).navigate(p, url, signal),
    snapshot: async () => ({ ...result(), sourceUrl: currentUrl, access: 'ready', transport: 'existing_document', httpStatus: 200, httpStatusSource: 'unknown' }),
  });
  const stop = new AbortController(), first = browser.read('/foro/index.php?topic=1.0', { signal: stop.signal });
  const firstRejected = assert.rejects(first, { code: 'CANCELLED' }); await firstStarted.promise;
  const next = browser.read('/foro/index.php?topic=2.0'); stop.abort(); await firstRejected; await nextStarted.promise;
  cdpGate.resolve({ send: async () => { stopCalls++; }, detach: async () => {} }); await delay(0); nextGate.resolve();
  assert.equal((await next).transport, 'browser_navigation'); assert.equal(stopCalls, 0); assert.equal(calls, 2);
  await browser.close();
});

test('nested transport and solver keep different tool deadlines isolated while bounding each helper budget', async () => {
  let calls = 0; const budgets: number[] = [];
  const solver = new HtmlSolverClient(config({ htmlSolverUrl: 'http://127.0.0.1:8191', htmlSolverTimeoutMs: 1000 }), fetcher(async (_input, init) => {
    const command = JSON.parse(String(init!.body)); calls++; budgets.push(command.maxTimeout);
    await pause(calls === 1 ? 100 : 10, init!.signal as AbortSignal);
    return new Response(JSON.stringify({ status: 'ok', solution: { response: html, url: command.url, status: 200 } }), { headers: { 'content-type': 'application/json' } });
  }));
  const transport = new ForumTransport(config({ transport: 'solver' as const, htmlSolverUrl: 'http://127.0.0.1:8191' }), { solver });
  const short = deadline(undefined, 30), long = deadline(undefined, 200);
  const first = transport.get('/foro/', { signal: short.signal });
  const rejected = assert.rejects(first, error => /TIMEOUT/.test((error as any).code));
  await delay(5); const peer = transport.get('/foro/', { signal: long.signal });
  await rejected; assert.equal((await peer).html, html);
  assert.equal(calls, 2); assert.ok(budgets[0]! <= 30); assert.ok(budgets[1]! <= 170);
  short.dispose(); long.dispose(); await transport.close();
});

test('actual SDK cancellation reaches the solver fetch and browser navigation stop command', async () => {
  for (const mode of ['solver', 'browser'] as const) {
    const entered = deferred(); let stopped = false, ioSignal: AbortSignal | undefined;
    const solver = new HtmlSolverClient(config({ htmlSolverUrl: 'http://127.0.0.1:8191', htmlSolverTimeoutMs: 1000 }), fetcher(async (_input, init) => { ioSignal = init!.signal as AbortSignal; entered.resolve(); return new Promise<Response>(() => {}); }));
    const browser = new BrowserSession(config());
    const page = { url: () => 'https://underc0de.org/foro/', route: async () => {}, unroute: async () => {}, context: () => ({ newCDPSession: async () => ({ send: async () => { stopped = true; }, detach: async () => {} }) }), goto: async () => { entered.resolve(); return new Promise<null>(() => {}); } } as unknown as Page;
    Object.assign(browser, { start: async () => page, document: (p: Page, url: string, _fresh: boolean, signal: AbortSignal) => (browser as any).navigate(p, url, signal) });
    const transport = new ForumTransport(config({ transport: mode, htmlSolverUrl: 'http://127.0.0.1:8191' }), { solver, browser });
    const { server } = createServer(config(), { transport });
    const client = new Client({ name: 'adapter-cancellation-regression', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
    const cancel = new AbortController(), read = client.callTool({ name: 'forum_status', arguments: {} }, undefined, { signal: cancel.signal });
    const rejected = assert.rejects(read); await entered.promise; cancel.abort(); await rejected;
    for (let turn = 0; turn < 20 && !(mode === 'solver' ? ioSignal?.aborted : stopped); turn++) await delay(1);
    assert.equal(mode === 'solver' ? ioSignal?.aborted : stopped, true, mode);
    await client.close(); await server.close();
  }
});

test('a late Camoufox context is closed after its cancelled launch without starting another engine', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-cancel-camoufox-'));
  const packageDirectory = path.join(directory, 'runtime', 'node_modules', 'camoufox');
  const modelDirectory = path.join(packageDirectory, 'node_modules', 'fpgen-js');
  await mkdir(modelDirectory, { recursive: true });
  await writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  const entry = path.join(packageDirectory, 'index.js');
  await writeFile(entry, `
    export const DefaultAddons = {};
    export const state = { closes: 0, launches: 0 };
    let enteredResolve, releaseResolve;
    export const entered = new Promise(resolve => { enteredResolve = resolve; });
    const gate = new Promise(resolve => { releaseResolve = resolve; });
    export function release() { releaseResolve(); }
    export async function Camoufox() { state.launches++; enteredResolve(); await gate; return { pages() { return []; }, async close() { state.closes++; } }; }
  `);
  await writeFile(path.join(modelDirectory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(path.join(modelDirectory, 'index.js'), 'export {};');
  await writeFile(path.join(modelDirectory, 'model.js'), 'export function isModelInstalled(){return true;}');
  const executable = path.join(directory, 'fixture-browser.exe'); await writeFile(executable, 'fixture');
  const runtime = await import(pathToFileURL(entry).href);
  const stop = new AbortController();
  try {
    const opening = launchCamoufox(config({ camoufoxRuntimeDir: path.join(directory, 'runtime'), camoufoxExecutable: executable }), stop.signal);
    const rejected = assert.rejects(opening, { code: 'CANCELLED' }); await runtime.entered; stop.abort(); await rejected;
    runtime.release(); await delay(0); assert.equal(runtime.state.closes, 1); assert.equal(runtime.state.launches, 1);
  } finally {
    runtime.release();
    assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep));
    await rm(directory, { recursive: true, force: true });
  }
});
