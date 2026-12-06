import type { Config } from './config.js';
import { BrowserSession } from './browser.js';
import { ForumError } from './errors.js';
import { HtmlSolverClient } from './html-solver.js';
import { ForumHttpClient, MAX_CACHE_BYTES, MAX_PENDING_REQUESTS, publicReadUrl, type HttpResult } from './http.js';

export interface ForumReadTransport {
  get(path: string, options?: { fresh?: boolean }): Promise<HttpResult>;
  status(): unknown;
}

/** Live reads only. Session data remain browser-owned; each backend owns its cache. */
export class ForumTransport implements ForumReadTransport {
  readonly http: ForumHttpClient;
  readonly browser: BrowserSession;
  readonly solver: HtmlSolverClient;
  private browserPreferred = false;
  private solverPreferred = false;
  private inFlight = new Map<string, Promise<HttpResult>>();
  private closed = false;
  private resettingSession = false;
  private closingTask?: Promise<void>;

  constructor(private readonly config: Config, dependencies: { http?: ForumHttpClient; browser?: BrowserSession; solver?: HtmlSolverClient } = {}) {
    this.http = dependencies.http ?? new ForumHttpClient(config);
    this.browser = dependencies.browser ?? new BrowserSession(config);
    this.solver = dependencies.solver ?? new HtmlSolverClient(config);
  }

  async get(path: string, options: { fresh?: boolean } = {}): Promise<HttpResult> {
    if (this.closed) throw new ForumError('TRANSPORT_CLOSED', 'This forum transport has closed. Create a new client.');
    if (this.resettingSession) throw new ForumError('CLIENT_BUSY', 'Wait for the dedicated browser session to finish closing.');
    const url = publicReadUrl(path), key = url.href;
    const pending = this.inFlight.get(key);
    if (pending) return { ...await pending };
    if (this.inFlight.size >= MAX_PENDING_REQUESTS) throw new ForumError('CLIENT_BUSY', 'Too many pending public reads. Wait for the current reads to finish.');
    const task = this.read(path, options);
    this.inFlight.set(key, task);
    try { return { ...await task }; }
    finally { if (this.inFlight.get(key) === task) this.inFlight.delete(key); }
  }

  private async read(path: string, options: { fresh?: boolean }): Promise<HttpResult> {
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
      pendingReads: this.inFlight.size,
      maxPendingReads: MAX_PENDING_REQUESTS,
      http: this.http.status(),
      cacheLimits: { perBackendSerializedBytes: MAX_CACHE_BYTES, combinedSerializedBytesUpperBound: (this.config.htmlSolverUrl ? 3 : 2) * MAX_CACHE_BYTES, heapOverheadAdditional: true },
      persistentContentStorage: false,
      browserProfilePersists: true,
      cookiesExported: false,
    };
  }

  openSession() {
    if (this.closed) throw new ForumError('TRANSPORT_CLOSED', 'This forum transport has closed.');
    return this.browser.openSession();
  }
  async sessionStatus() { return { ...await this.browser.status(), htmlSolver: this.solver.status() }; }
  async closeSession() {
    if (this.resettingSession) throw new ForumError('CLIENT_BUSY', 'A dedicated browser close is already pending.');
    this.resettingSession = true;
    this.solver.clearCache();
    try { return await this.browser.closeSession(); }
    finally { this.resettingSession = false; }
  }
  close(): Promise<void> {
    if (this.closingTask) return this.closingTask;
    this.closed = true;
    this.closingTask = (async () => {
      await Promise.allSettled([...this.inFlight.values()]);
      this.http.clearCache();
      await this.solver.close();
      await this.browser.close();
    })();
    return this.closingTask;
  }
}
