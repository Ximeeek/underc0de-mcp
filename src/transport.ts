import { CancellableReads, checkCancelled, TOOL_DEADLINE_MS } from './cancellation.js';
import type { Config } from './config.js';
import { BrowserSession } from './browser.js';
import { ForumError } from './errors.js';
import { HtmlSolverClient } from './html-solver.js';
import { ForumHttpClient, MAX_CACHE_BYTES, MAX_PENDING_REQUESTS, publicReadUrl, type HttpResult } from './http.js';

export interface ForumReadTransport {
  get(path: string, options?: { fresh?: boolean; signal?: AbortSignal }): Promise<HttpResult>;
  status(): unknown;
}

/** Live reads only. Session data remain browser-owned; each backend owns its cache. */
export class ForumTransport implements ForumReadTransport {
  readonly http: ForumHttpClient;
  readonly browser: BrowserSession;
  readonly solver: HtmlSolverClient;
  private browserPreferred = false;
  private solverPreferred = false;
  private reads = new CancellableReads<HttpResult>(MAX_PENDING_REQUESTS, false);
  private closed = false;
  private resettingSession = false;
  private closingTask?: Promise<void>;

  constructor(private readonly config: Config, dependencies: { http?: ForumHttpClient; browser?: BrowserSession; solver?: HtmlSolverClient } = {}) {
    this.http = dependencies.http ?? new ForumHttpClient(config);
    this.browser = dependencies.browser ?? new BrowserSession(config);
    this.solver = dependencies.solver ?? new HtmlSolverClient(config);
  }

  async get(path: string, options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<HttpResult> {
    if (this.closed) throw new ForumError('TRANSPORT_CLOSED', 'This forum transport has closed. Create a new client.');
    if (this.resettingSession) throw new ForumError('CLIENT_BUSY', 'Wait for the dedicated browser session to finish closing.');
    const url = publicReadUrl(path), key = url.href;
    checkCancelled(options.signal);
    const result = await this.reads.get(key, options.signal, TOOL_DEADLINE_MS, signal => this.read(path, { ...options, signal }));
    return { ...result };
  }

  private async read(path: string, options: { fresh?: boolean; signal?: AbortSignal }): Promise<HttpResult> {
    if (this.config.transport === 'http') return this.http.get(path, options);
    if (this.config.transport === 'solver' || this.solverPreferred) return this.solver.get(path, options);
    if (this.config.transport === 'auto' && !this.browserPreferred) {
      try { return await this.http.get(path, options); }
      catch (error) {
        if (!(error instanceof ForumError) || !['CHALLENGE_REQUIRED', 'ACCESS_DENIED'].includes(error.code)) throw error;
        this.http.clearCache();
        if (this.config.htmlSolverUrl) { this.solverPreferred = true; return this.solver.get(path, options); }
        this.browserPreferred = true;
      }
    }
    try { return await this.browser.read(path, options); }
    catch (error) {
      if (!this.config.htmlSolverUrl || !(error instanceof ForumError) || error.code !== 'CHALLENGE_REQUIRED') throw error;
      this.solverPreferred = true;
      return this.solver.get(path, options);
    }
  }

  status() {
    return {
      configuredTransport: this.config.transport,
      activeReadTransport: this.config.transport === 'solver' || this.solverPreferred ? 'solver' : this.config.transport === 'browser' || this.browserPreferred ? 'browser' : 'http',
      browserEngine: this.config.browserEngine,
      browserOwnership: this.config.attachProfileDir || this.config.cdpEndpoint ? 'attached' : 'managed',
      browserFallbackTriggered: this.browserPreferred,
      htmlSolverFallbackTriggered: this.solverPreferred,
      htmlSolver: this.solver.status(),
      browserCache: this.browser.cacheStats(),
      pendingReads: this.reads.size,
      maxPendingReads: MAX_PENDING_REQUESTS,
      http: this.http.status(),
      cacheLimits: { perBackendSerializedBytes: MAX_CACHE_BYTES, combinedSerializedBytesUpperBound: (this.config.htmlSolverUrl ? 3 : 2) * MAX_CACHE_BYTES, heapOverheadAdditional: true },
      persistentContentStorage: false,
      browserProfilePersists: true,
      cookiesExported: false,
    };
  }

  openSession(signal?: AbortSignal) {
    if (this.closed) throw new ForumError('TRANSPORT_CLOSED', 'This forum transport has closed.');
    return this.browser.openSession(signal);
  }
  async sessionStatus(signal?: AbortSignal) { return { ...await this.browser.status(signal), htmlSolver: this.solver.status() }; }
  async closeSession(signal?: AbortSignal) {
    if (this.resettingSession) throw new ForumError('CLIENT_BUSY', 'A dedicated browser close is already pending.');
    this.resettingSession = true;
    this.solver.clearCache();
    try { return await this.browser.closeSession(signal); }
    finally { this.resettingSession = false; }
  }
  close(): Promise<void> {
    if (this.closingTask) return this.closingTask;
    this.closed = true;
    this.closingTask = (async () => {
      await this.reads.settled();
      this.http.clearCache();
      await this.solver.close();
      await this.browser.close();
    })();
    return this.closingTask;
  }
}
