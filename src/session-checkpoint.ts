import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { FORUM_ORIGIN, publicReadUrl } from './http.js';

const FILE_NAME = 'session-checkpoint.json';
const MAX_BYTES = 16 * 1024;
const MAX_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/** Local timing and document identity only; never cookies, headers or content. */
export type SessionCheckpoint = {
  version: 1;
  browserId: string;
  url: string;
  timeOrigin: number;
  httpStatus: number;
  httpStatusSource: 'navigation_response' | 'performance_navigation' | 'unknown';
  cloudflareChallenge: boolean;
  lastStarted: number;
  cooldownUntil: number;
  pendingChallenge?: string;
};

function canonicalReadUrl(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 8192 || /[\x00-\x20\x7f\\]/.test(input)) return false;
  try {
    const url = new URL(input);
    return url.origin === FORUM_ORIGIN && !url.username && !url.password && !url.hash
      && publicReadUrl(url.pathname + url.search).href === input;
  } catch { return false; }
}

function validate(input: unknown, now: number): SessionCheckpoint | undefined {
  if (!Number.isSafeInteger(now) || now < 1 || now > 8.64e15 || !input || typeof input !== 'object' || Array.isArray(input)) return;
  const value = input as Record<string, unknown>;
  if (value.version !== 1 || typeof value.browserId !== 'string' || !/^[a-f0-9]{64}$/.test(value.browserId)
    || !canonicalReadUrl(value.url) || typeof value.timeOrigin !== 'number' || !Number.isFinite(value.timeOrigin) || value.timeOrigin <= 0 || value.timeOrigin > now
    || typeof value.lastStarted !== 'number' || !Number.isSafeInteger(value.lastStarted) || value.lastStarted < 0 || value.lastStarted > now
    || typeof value.cooldownUntil !== 'number' || !Number.isSafeInteger(value.cooldownUntil) || value.cooldownUntil < 0 || value.cooldownUntil > now + MAX_COOLDOWN_MS
    || typeof value.httpStatus !== 'number' || !Number.isInteger(value.httpStatus) || value.httpStatus !== 0 && (value.httpStatus < 100 || value.httpStatus > 599)
    || !['navigation_response', 'performance_navigation', 'unknown'].includes(value.httpStatusSource as string)
    || (value.httpStatus === 0) !== (value.httpStatusSource === 'unknown')
    || typeof value.cloudflareChallenge !== 'boolean'
    || value.pendingChallenge !== undefined && !canonicalReadUrl(value.pendingChallenge)) return;
  // Deliberately construct a new object so extra input fields cannot persist.
  return {
    version: 1,
    browserId: value.browserId,
    url: value.url,
    timeOrigin: value.timeOrigin,
    httpStatus: value.httpStatus,
    httpStatusSource: value.httpStatusSource as SessionCheckpoint['httpStatusSource'],
    cloudflareChallenge: value.cloudflareChallenge,
    lastStarted: value.lastStarted,
    cooldownUntil: value.cooldownUntil > now ? value.cooldownUntil : 0,
    ...(value.pendingChallenge === undefined ? {} : { pendingChallenge: value.pendingChallenge as string }),
  };
}

async function safeDirectory(directory: string): Promise<boolean> {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || /[\x00-\x1f\x7f]/.test(directory)) return false;
  const resolved = path.resolve(directory);
  if (resolved === path.parse(resolved).root) return false;
  // realpath equality rejects ordinary Windows 8.3 aliases such as RUNNER~1.
  // Walk lexical ancestors: aliases are folders, while links/junctions are not.
  let current = resolved;
  for (let depth = 0; depth < 128; depth++) {
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) return false;
    const parent = path.dirname(current);
    if (parent === current) return true;
    current = parent;
  }
  return false;
}

/** A mismatched browser may not inherit pacing or document status. */
export async function readSessionCheckpoint(directory: string, browserId: string, now = Date.now()): Promise<SessionCheckpoint | undefined> {
  try {
    if (!/^[a-f0-9]{64}$/.test(browserId) || !await safeDirectory(directory)) return;
    const file = path.join(directory, FILE_NAME);
    const before = await lstat(file);
    if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_BYTES) return;
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > MAX_BYTES || opened.dev !== before.dev || opened.ino !== before.ino) return;
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > MAX_BYTES) return;
      const value = validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))), now);
      return value?.browserId === browserId ? value : undefined;
    } finally { await handle.close(); }
  } catch { return; }
}

/** Optional atomic metadata: inability to save must not break forum access. */
export async function writeSessionCheckpoint(directory: string, checkpoint: SessionCheckpoint): Promise<void> {
  let temporary: string | undefined;
  try {
    const value = validate(checkpoint, Date.now());
    if (!value || !await safeDirectory(directory)) return;
    const file = path.join(directory, FILE_NAME);
    const before = await lstat(file).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    });
    if (before && (!before.isFile() || before.isSymbolicLink())) return;
    const text = JSON.stringify(value) + '\n';
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return;
    temporary = path.join(directory, `${FILE_NAME}.${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(text, 'utf8'); }
    finally { await handle.close(); }
    if (!await safeDirectory(directory)) return;
    const current = await lstat(file).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    });
    if (current && (!current.isFile() || current.isSymbolicLink())) return;
    await rename(temporary, file);
  } catch { /* Optional checkpoints never replace the browser as source of truth. */ }
  finally { if (temporary) await unlink(temporary).catch(() => {}); }
}
