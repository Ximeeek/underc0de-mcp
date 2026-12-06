import { ForumError } from './errors.js';

/** Leave room for the host to serialize accumulated evidence before its 90s cap. */
export const TOOL_DEADLINE_MS = 70_000;
const budgets = new WeakMap<AbortSignal, number>();
export function remainingBudget(signal: AbortSignal | undefined, cap: number): number { return Math.max(1, Math.min(cap, signal ? (budgets.get(signal) ?? Infinity) - Date.now() : cap)); }

export function abortError(signal: AbortSignal): ForumError {
  return signal.reason instanceof ForumError ? signal.reason : new ForumError('CANCELLED', 'The caller cancelled this public read.');
}
export function checkCancelled(signal?: AbortSignal): void { if (signal?.aborted) throw abortError(signal); }

export function deadline(parent: AbortSignal | undefined, milliseconds: number, code = 'TIMEOUT') {
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason instanceof ForumError ? parent.reason : new ForumError('CANCELLED', 'The caller cancelled this public read.'));
  if (parent?.aborted) abort(); else parent?.addEventListener('abort', abort, { once: true });
  milliseconds = remainingBudget(parent, milliseconds);
  budgets.set(controller.signal, Date.now() + milliseconds);
  const timer = setTimeout(() => controller.abort(new ForumError(code, 'The public read exhausted its total operation deadline.', { timeoutMs: milliseconds, includesQueueAndPacing: true })), milliseconds);
  return { signal: controller.signal, dispose: () => { clearTimeout(timer); parent?.removeEventListener('abort', abort); } };
}

/** Bounds libraries that lack AbortSignal while the callback stops their actual I/O. */
export function interruptible<T>(operation: Promise<T>, signal?: AbortSignal, stop?: () => void): Promise<T> {
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    const abort = () => { try { stop?.(); } catch { /* The original cancellation remains authoritative. */ } reject(abortError(signal)); };
    if (signal.aborted) { abort(); void operation.catch(() => {}); return; }
    signal.addEventListener('abort', abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort)).catch(() => {});
  });
}
export async function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  checkCancelled(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await interruptible(new Promise<void>(resolve => { timer = setTimeout(resolve, milliseconds); }), signal); }
  finally { if (timer) clearTimeout(timer); }
}

type Entry<T> = { key: string; controller: AbortController; operation: (signal: AbortSignal) => Promise<T>; promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void; callers: number; started: boolean; timer: ReturnType<typeof setTimeout> };

/** Bounded removable queue. Cancelling one subscriber never cancels another. */
export class CancellableReads<T> {
  private entries = new Map<string, Entry<T>>();
  private queue: Entry<T>[] = [];
  private active = 0;
  private running = new Set<Promise<void>>();
  constructor(private readonly maxPending = 32, private readonly serialized = true, private readonly timeoutCode = 'TIMEOUT', private readonly holdActiveUntilSettled = false) {}
  get size() { return this.entries.size; }
  private readKey(key: string, parent?: AbortSignal) {
    const parentDeadline = parent ? budgets.get(parent) : undefined;
    return parentDeadline === undefined ? key : key + '\u0000deadline=' + parentDeadline;
  }
  has(key: string, parent?: AbortSignal) { return this.entries.has(this.readKey(key, parent)); }
  async get(key: string, parent: AbortSignal | undefined, timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    checkCancelled(parent);
    // A solver cannot extend an already-dispatched maxTimeout. Share only reads
    // with compatible absolute budgets, so a shorter tool cannot expire a peer.
    key = this.readKey(key, parent);
    let entry = this.entries.get(key);
    if (entry?.controller.signal.aborted) entry = undefined;
    if (!entry) {
      if (this.entries.size >= this.maxPending) throw new ForumError('CLIENT_BUSY', 'Too many pending public reads. Wait for existing reads to finish.');
      let resolve!: (value: T) => void, reject!: (error: unknown) => void;
      const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
      void promise.catch(() => {});
      const controller = new AbortController();
      const jobTimeoutMs = remainingBudget(parent, timeoutMs);
      budgets.set(controller.signal, Date.now() + jobTimeoutMs);
      const timer = setTimeout(() => controller.abort(new ForumError(this.timeoutCode, 'The shared public read exhausted its total deadline.', { timeoutMs: jobTimeoutMs, includesQueueAndPacing: true })), jobTimeoutMs);
      entry = { key, controller, operation, promise, resolve, reject, callers: 0, started: false, timer };
      const admitted = entry;
      controller.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        if (this.entries.get(key) === admitted) this.entries.delete(key);
        this.queue = this.queue.filter(item => item !== admitted);
        reject(abortError(controller.signal));
      }, { once: true });
      this.entries.set(key, entry); this.queue.push(entry);
    }
    entry.callers++;
    const scope = deadline(parent, timeoutMs, this.timeoutCode);
    // Start after subscribing so a synchronous cache/backend error has an owner.
    this.drain();
    try { return await interruptible(entry.promise, scope.signal); }
    finally {
      scope.dispose();
      entry.callers--;
      if (entry.callers === 0 && this.entries.get(key) === entry) {
        entry.controller.abort(scope.signal.aborted ? abortError(scope.signal) : new ForumError('CANCELLED', 'No callers remain for this read.'));
        this.entries.delete(key);
        if (!entry.started) { this.queue = this.queue.filter(item => item !== entry); entry.reject(abortError(entry.controller.signal)); }
      }
    }
  }
  private drain() {
    while ((!this.serialized || this.active === 0) && this.queue.length) {
      const entry = this.queue.shift()!;
      if (entry.controller.signal.aborted) continue;
      entry.started = true; this.active++;
      const operation = Promise.resolve().then(() => { checkCancelled(entry.controller.signal); return entry.operation(entry.controller.signal); });
      const running = (this.holdActiveUntilSettled ? operation : interruptible(operation, entry.controller.signal)).then(entry.resolve, entry.reject).finally(() => {
        clearTimeout(entry.timer);
        if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
        this.active--; this.drain();
      });
      this.running.add(running);
      void running.finally(() => this.running.delete(running));
    }
  }
  async settled(): Promise<void> { await Promise.allSettled([...this.entries.values()].map(entry => entry.promise as Promise<unknown>).concat([...this.running])); }
}
