import { randomUUID } from 'node:crypto';
import { checkCancelled, interruptible } from './cancellation.js';
import type { Page } from 'playwright-core';
import { ForumError } from './errors.js';
import { publicReadUrl } from './http.js';

const ORIGIN = 'https://underc0de.org';
export type BrowserReadResult = {
  ok: true;
  url: string;
  status: number;
  html: string;
  encoding: string;
  fetchedAt: string;
  cloudflareChallenge: boolean;
  retryAfter?: string;
} | { ok: false; reason: 'different_origin' | 'network_error' | 'not_html' | 'too_large' | 'timeout' | 'invalid_encoding' | 'unsafe_redirect' };

/** An allowlisted GET in the current origin; all cookies remain inside the browser. */
export async function readInBrowser(page: Page, input: string, timeoutMs: number, _fresh: boolean, maxBytes: number, signal?: AbortSignal): Promise<BrowserReadResult> {
  checkCancelled(signal);
  const requestKey = randomUUID();
  let target: string;
  if (input.startsWith('/')) target = publicReadUrl(input).href;
  else {
    let url: URL;
    try { url = new URL(input); } catch { throw new ForumError('INVALID_URL', 'Expected a fixed-origin public forum read URL.'); }
    if (url.origin !== ORIGIN || url.username || url.password) throw new ForumError('INVALID_URL', 'Only fixed-origin public Underc0de reads are supported.');
    target = publicReadUrl(url.pathname + url.search + url.hash).href;
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) throw new ForumError('INVALID_ARGUMENT', 'Browser timeout and response byte budget are outside their supported ranges.');
  try { if (new URL(page.url()).origin !== ORIGIN) return { ok: false, reason: 'different_origin' }; }
  catch { return { ok: false, reason: 'different_origin' }; }
  let result: BrowserReadResult;
  try {
    result = await interruptible(page.evaluate(async ({ target, timeout, maxBytes, requestKey }) => {
      if (location.origin !== new URL(target).origin) return { ok: false as const, reason: 'different_origin' as const };
      const controller = new AbortController();
      const requests = ((globalThis as typeof globalThis & { __underc0deReads?: Map<string, AbortController> }).__underc0deReads ??= new Map());
      requests.set(requestKey, controller);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      controller.signal.addEventListener('abort', () => { void reader?.cancel().catch(() => {}); }, { once: true });
      // Keep this callback self-contained when serialized by Playwright, including under tsx.
      const timedOut = new Promise<{ ok: false; reason: 'timeout' }>(resolve => {
        timer = setTimeout(() => { controller.abort(); void reader?.cancel().catch(() => {}); resolve({ ok: false, reason: 'timeout' }); }, timeout);
      });
      const operation = (async () => {
        try {
          const response = await fetch(target, {
            method: 'GET', credentials: 'same-origin', redirect: 'error',
            // The MCP cache preserves original dates; real browser reads revalidate.
            cache: 'no-cache', signal: controller.signal,
            headers: { Accept: 'text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9' },
          });
          if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); return { ok: false as const, reason: 'timeout' as const }; }
          if (response.redirected || response.type === 'opaqueredirect' || response.url !== target) { void response.body?.cancel().catch(() => {}); return { ok: false as const, reason: 'unsafe_redirect' as const }; }
          const contentType = response.headers.get('content-type') ?? '';
          if (!/^(?:text\/(?:html|xml)|application\/(?:xhtml\+xml|rss\+xml|atom\+xml|xml))\b/i.test(contentType) || !response.body) { void response.body?.cancel().catch(() => {}); return { ok: false as const, reason: 'not_html' as const }; }
          const declared = Number(response.headers.get('content-length'));
          if (Number.isFinite(declared) && declared > maxBytes) { void response.body.cancel().catch(() => {}); return { ok: false as const, reason: 'too_large' as const }; }
          reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          for (;;) {
            const chunk = await reader.read();
            if (controller.signal.aborted) return { ok: false as const, reason: 'timeout' as const };
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > maxBytes) { void reader.cancel().catch(() => {}); return { ok: false as const, reason: 'too_large' as const }; }
            chunks.push(chunk.value);
          }
          const bytes = new Uint8Array(size);
          let at = 0;
          for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
          const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 2048));
          const label = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1] ?? /(?:encoding\s*=\s*["']|charset\s*=\s*["']?)([a-zA-Z0-9_-]+)/i.exec(head)?.[1] ?? 'utf-8';
          let encoding: string;
          if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf || /^(?:utf-?8|us-ascii)$/i.test(label)) encoding = 'utf-8';
          else if (/^(?:windows-?1252|cp1252|iso-?8859-?1|latin-?1)$/i.test(label)) encoding = 'windows-1252';
          else return { ok: false as const, reason: 'invalid_encoding' as const };
          let html: string;
          try { html = new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { return { ok: false as const, reason: 'invalid_encoding' as const }; }
          const retryAfter = response.headers.get('retry-after');
          return { ok: true as const, url: response.url, status: response.status, html, encoding, fetchedAt: new Date().toISOString(), cloudflareChallenge: response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge', ...(retryAfter ? { retryAfter } : {}) };
        } catch { return { ok: false as const, reason: controller.signal.aborted ? 'timeout' as const : 'network_error' as const }; }
        finally { try { reader?.releaseLock(); } catch { /* A timed-out read may still be cancelling. */ } }
      })();
      try { return await Promise.race([operation, timedOut]); }
      finally { if (timer !== undefined) clearTimeout(timer); requests.delete(requestKey); }
    }, { target, timeout: timeoutMs, maxBytes, requestKey }), signal, () => {
      void page.evaluate(key => {
        const requests = (globalThis as typeof globalThis & { __underc0deReads?: Map<string, AbortController> }).__underc0deReads;
        requests?.get(key)?.abort(); requests?.delete(key);
      }, requestKey).catch(() => {});
    });
  } catch { checkCancelled(signal); return { ok: false, reason: 'network_error' }; }
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') return { ok: false, reason: 'network_error' };
  if (result.ok) {
    if (typeof result.html !== 'string' || result.html.length > maxBytes || !Number.isInteger(result.status) || result.status < 100 || result.status > 599 || typeof result.url !== 'string') return { ok: false, reason: 'network_error' };
    try {
      const url = new URL(result.url);
      if (url.origin !== ORIGIN || url.username || url.password || publicReadUrl(url.pathname + url.search + url.hash).href !== target) return { ok: false, reason: 'unsafe_redirect' };
    } catch { return { ok: false, reason: 'unsafe_redirect' }; }
  }
  return result;
}
