import { ForumError } from './errors.js';

export const ORIGIN = 'https://underc0de.org';
export const FORUM_HOME = ORIGIN + '/foro/';
export type TopicReference = { id: number | null; offset: number; messageId: number | null; path: string };
export type BoardReference = { id: number | null; offset: number; path: string };
export function id(value: number | string, label = 'ID'): number {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 2_147_483_647) {
    throw new ForumError('INVALID_ARGUMENT', label + ' must be a positive integer no greater than 2147483647.');
  }
  return Number(value);
}
export function offset(value: number, label = 'offset'): number {
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) throw new ForumError('INVALID_ARGUMENT', label + ' must be between 0 and 1000000.');
  return value;
}
const blockedSlugs = new Set(['index.php', 'admin', 'admin.php', 'moderate', 'profile', 'perfil', 'profiles', 'login', 'logout', 'register', 'registrarse', 'ingresar', 'search', 'search2', 'buscar', 'pm', 'post', 'post2', 'reply', 'remove', 'delete', 'modify', 'attach', 'attachment', 'attachments', 'download', 'dlattach', 'notify', 'markasread', 'report', 'reporttm', 'activate', 'reminder', 'help', 'ayuda', 'mlist', 'members', 'calendar', 'stats', 'who', 'recent', 'unread', 'unreadreplies', 'tema', 'tag', 'tags', 'rss', 'sitemap.xml', 'funciones']);
const slug = /^[a-zA-Z0-9_%~-]{1,200}$/;
function inputUrl(input: string): URL {
  if (input.length > 4096 || /[\x00-\x20\x7f\\]/.test(input) || /%(?:2e|2f|5c|3f|23|3b|00|0a|0d)/i.test(input.split(/[?#]/)[0]!)) throw new ForumError('INVALID_URL', 'Use a bounded public Underc0de forum URL without encoded path delimiters.');
  let url: URL;
  try { url = new URL(input); } catch { throw new ForumError('INVALID_URL', 'Use a numeric ID or an absolute public Underc0de forum URL.'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.hostname !== 'underc0de.org' || url.port || url.username || url.password || !url.pathname.startsWith('/foro/')) throw new ForumError('INVALID_URL', 'Only public underc0de.org/foro/ URLs are accepted.');
  if (url.hash && !/^#msg[1-9]\d{0,9}$/.test(url.hash)) throw new ForumError('INVALID_URL', 'Only exact message fragments are supported.');
  url.protocol = 'https:';
  return url;
}
function parameters(url: URL): URLSearchParams {
  const query = new URLSearchParams(url.search.slice(1).replace(/;/g, '&'));
  const seen = new Set<string>();
  for (const [key] of query) { if (seen.has(key)) throw new ForumError('INVALID_URL', 'Duplicate forum URL parameters are not allowed.'); seen.add(key); }
  return query;
}
function friendlyParts(url: URL): string[] {
  if (url.search || !url.pathname.endsWith('/')) throw new ForumError('INVALID_URL', 'Friendly forum URLs must have a trailing slash and no query parameters.');
  const parts = url.pathname.slice('/foro/'.length, -1).split('/');
  if (parts.some(part => { try { const decoded = decodeURIComponent(part); return !slug.test(part) || !/^[\p{L}\p{N}_~-]+$/u.test(decoded) || blockedSlugs.has(decoded.toLowerCase()); } catch { return true; } })) throw new ForumError('INVALID_URL', 'Unsupported public forum route.');
  return parts;
}
export function topicReference(input: number | string): TopicReference {
  if (/^\d+$/.test(String(input))) { const topic = id(input, 'topic'); return { id: topic, offset: 0, messageId: null, path: '/foro/index.php?topic=' + topic + '.0' }; }
  const url = inputUrl(String(input)), query = parameters(url);
  let topicId: number | null = null, start = 0, messageId: number | null = null, path: string;
  if (url.pathname === '/foro/index.php') {
    if (query.size !== 1 || !['topic', 'msg'].includes([...query.keys()][0]!)) throw new ForumError('INVALID_URL', 'Topic URLs cannot include actions, sessions or unrelated query parameters.');
    if (query.has('msg')) { messageId = id(query.get('msg')!, 'message'); path = '/foro/index.php?msg=' + messageId; }
    else {
      const match = /^(\d+)\.(\d+|msg\d+)$/.exec(query.get('topic') ?? '');
      if (!match) throw new ForumError('INVALID_URL', 'Expected a native topic ID and numeric offset or exact message marker.');
      topicId = id(match[1]!, 'topic');
      if (match[2]!.startsWith('msg')) messageId = id(match[2]!.slice(3), 'message'); else start = offset(Number(match[2]));
      path = '/foro/index.php?topic=' + topicId + '.' + (messageId ? 'msg' + messageId : start);
    }
  } else {
    const parts = friendlyParts(url), tail = parts.at(-1)!;
    if (/^msg[1-9]\d*$/.test(tail)) { messageId = id(tail.slice(3), 'message'); parts.pop(); }
    else if (/^\d+$/.test(tail)) { start = offset(Number(tail)); parts.pop(); }
    if (parts.length < 2 || parts.length > 3 || parts.some(part => /^\d+$/.test(part))) throw new ForumError('INVALID_URL', 'Expected a public topic route containing a board and a topic slug.');
    // Slugs are opaque: a numeric title prefix is not evidence of a native ID.
    path = '/foro/' + parts.join('/') + '/' + (messageId ? 'msg' + messageId + '/' : start ? start + '/' : '');
  }
  const hashId = url.hash ? id(url.hash.slice(4), 'message') : null;
  if (hashId && messageId && hashId !== messageId) throw new ForumError('INVALID_URL', 'Message markers in this URL disagree.');
  messageId ??= hashId;
  return { id: topicId, offset: start, messageId, path };
}
export function boardReference(input: number | string): BoardReference {
  if (/^\d+$/.test(String(input))) { const board = id(input, 'board'); return { id: board, offset: 0, path: '/foro/index.php?board=' + board + '.0' }; }
  const url = inputUrl(String(input)), query = parameters(url);
  if (url.hash) throw new ForumError('INVALID_URL', 'Board URLs cannot include a message fragment.');
  if (url.pathname === '/foro/index.php') {
    const match = query.size === 1 ? /^(\d+)\.(\d+)$/.exec(query.get('board') ?? '') : null;
    if (!match) throw new ForumError('INVALID_URL', 'Board URLs cannot include actions, sessions or unrelated query parameters.');
    const board = id(match[1]!, 'board'), start = offset(Number(match[2]));
    return { id: board, offset: start, path: '/foro/index.php?board=' + board + '.' + start };
  }
  const parts = friendlyParts(url); let start = 0;
  if (parts.length === 2 && /^\d+$/.test(parts[1]!)) start = offset(Number(parts.pop()));
  if (parts.length !== 1 || /^[a-z]{2}$/i.test(parts[0]!) || /^\d+$/.test(parts[0]!)) throw new ForumError('INVALID_URL', 'Expected a public board slug or numeric board ID.');
  return { id: null, offset: start, path: '/foro/' + parts[0] + '/' + (start ? start + '/' : '') };
}
export function topicPath(topic: number | string, start?: number, messageId?: number | null): string {
  const ref = topicReference(topic), target = messageId === undefined ? ref.messageId : messageId, position = offset(start ?? ref.offset);
  if (ref.id) return '/foro/index.php?topic=' + ref.id + '.' + (target ? 'msg' + id(target, 'message') : position);
  if (ref.path.startsWith('/foro/index.php?msg=')) { if (position) throw new ForumError('INVALID_ARGUMENT', 'An exact message URL cannot be combined with a page offset.'); return '/foro/index.php?msg=' + id(target ?? ref.messageId!, 'message'); }
  const base = ref.path.replace(/\/(?:msg[1-9]\d*|\d+)\/$/, '/');
  return base + (target ? 'msg' + id(target, 'message') + '/' : position ? position + '/' : '');
}
export function boardPath(board: number | string, start?: number): string {
  const ref = boardReference(board), position = offset(start ?? ref.offset);
  if (ref.id) return '/foro/index.php?board=' + ref.id + '.' + position;
  return ref.path.replace(/\/\d+\/$/, '/') + (position ? position + '/' : '');
}
export function publicLink(raw: string | undefined, base = FORUM_HOME): string | null {
  if (!raw || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.hostname === 'underc0de.org') {
      const sensitive = /^(?:phpsessid|sesc|sc|sid|__cf_chl_.*|cf_chl_.*)$/i;
      // SMF may carry cookieless session IDs in path parameters. Never echo them.
      if (/(?:^|[;/])(?:phpsessid|sesc|sc|sid|__cf_chl_[^=;/]*|cf_chl_[^=;/]*)=/i.test(decodeURIComponent(url.pathname))) return null;
      const params = new URLSearchParams(url.search.slice(1).replace(/;/g, '&'));
      const safe = [...params].filter(([key]) => !sensitive.test(key));
      if (safe.length !== params.size) url.search = new URLSearchParams(safe).toString();
    }
    return url.href;
  } catch { return null; }
}
export function topicIdFromLink(raw: string | undefined): number | null { try { return raw ? topicReference(publicLink(raw) ?? '').id : null; } catch { return null; } }
export function boardIdFromLink(raw: string | undefined): number | null { try { return raw ? boardReference(publicLink(raw) ?? '').id : null; } catch { return null; } }
export function encodeSearch(value: string): string {
  if (/[\x00-\x1f\x7f]/.test(value)) throw new ForumError('INVALID_ARGUMENT', 'Search terms cannot contain control characters.');
  try { return encodeURIComponent(value.normalize('NFC')).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase()); }
  catch { throw new ForumError('INVALID_ARGUMENT', 'Search terms must contain valid Unicode.'); }
}
export type SearchOptions = { query: string; boardIds?: number[]; start?: number; titleOnly?: boolean; match?: 'all' | 'any'; sort?: 'relevance' | 'newest' | 'oldest' | 'most_replies'; minAgeDays?: number; maxAgeDays?: number; author?: string };
export function searchPath(options: SearchOptions): string {
  const query = options.query.trim();
  if (query.length < 3 || query.length > 100) throw new ForumError('INVALID_ARGUMENT', 'Native search query must contain 3–100 characters, matching the observed search form.');
  const minAge = options.minAgeDays ?? 0, maxAge = options.maxAgeDays ?? 9999;
  if (![minAge, maxAge].every(n => Number.isInteger(n) && n >= 0 && n <= 99999) || minAge > maxAge) throw new ForumError('INVALID_ARGUMENT', 'Age filters must satisfy 0 <= minAgeDays <= maxAgeDays <= 99999.');
  const sorts = { relevance: 'relevance|desc', newest: 'id_msg|desc', oldest: 'id_msg|asc', most_replies: 'num_replies|desc' };
  const sort = sorts[options.sort ?? 'relevance'];
  if (!sort) throw new ForumError('INVALID_ARGUMENT', 'Unknown native search sort.');
  if (options.match !== undefined && !['all', 'any'].includes(options.match)) throw new ForumError('INVALID_ARGUMENT', 'Unknown search match mode.');
  if ((options.boardIds?.length ?? 0) > 20) throw new ForumError('INVALID_ARGUMENT', 'At most 20 board filters are allowed.');
  const author = options.author ?? '*';
  if (!author.trim() || author.length > 80) throw new ForumError('INVALID_ARGUMENT', 'Author filter must contain 1–80 characters.');
  const pairs: [string, string][] = [['action', 'search2'], ['search', query], ['advanced', '1'], ['searchtype', options.match === 'any' ? '2' : '1'], ['userspec', author], ['minage', String(minAge)], ['maxage', String(maxAge)], ['sort', sort], ['start', String(offset(options.start ?? 0))]];
  if (options.titleOnly) pairs.push(['subject_only', '1']);
  for (const board of new Set(options.boardIds)) pairs.push(['brd[' + id(board, 'board') + ']', String(board)]);
  return '/foro/index.php?' + pairs.map(([key, value]) => key + '=' + encodeSearch(value)).join(';');
}
