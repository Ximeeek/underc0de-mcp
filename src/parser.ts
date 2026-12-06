import { load, type CheerioAPI, type Cheerio } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { ForumError } from './errors.js';
import { truncateUnicode } from './unicode.js';
import { ORIGIN, FORUM_HOME, boardReference, topicReference, topicPath, publicLink } from './urls.js';

type Selection = Cheerio<AnyNode>;
export const clean = (text: string): string => text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
export type ForumDate = { raw: string; localDateTime: string | null; timeZone: null };
const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const englishMonths = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export function forumDate(text: string): ForumDate {
  const raw = clean(text).replace(/^«\s*(?:(?:Respuesta|Reply)\s*#\d+\s*)?(?:en|on):\s*/i, '').replace(/\s*»$/, '');
  const dayFirst = /\b(\d{1,2})[\s,]+(\p{L}+)[\s,]+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/iu.exec(raw);
  const monthFirst = /\b(\p{L}+)\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/iu.exec(raw);
  const match = dayFirst ?? monthFirst;
  if (!match) return { raw, localDateTime: null, timeZone: null };
  const name = (dayFirst ? match[2] : match[1])!.toLowerCase();
  let month = months.indexOf(name) + 1;
  if (!month) month = englishMonths.indexOf(name) + 1;
  const day = Number(dayFirst ? match[1] : match[2]), year = Number(match[3]);
  let hour = Number(match[4]); const minute = Number(match[5]), second = Number(match[6] ?? 0), meridian = match[7]?.toLowerCase();
  // Some historical templates append am/pm to a 24-hour time. Preserve 13..23.
  if (meridian && hour >= 1 && hour <= 12) hour = hour % 12 + (meridian === 'pm' ? 12 : 0);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = month > 0 && year >= 1900 && year <= 9999 && day >= 1 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour <= 23 && minute <= 59 && second <= 59;
  const pad = (value: number) => String(value).padStart(2, '0');
  return { raw, localDateTime: valid ? `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}` : null, timeZone: null };
}
function plain($: CheerioAPI, root: Selection, preserveSpaces = false): string {
  const copy = root.clone();
  copy.find('script,style,noscript,iframe,object,embed,form,input,button').remove();
  copy.find('br').replaceWith('\n');
  copy.find('p,div,li,ul,ol,tr,pre,blockquote,h1,h2,h3,h4,hr').each((_, e) => { $(e).append('\n'); });
  copy.find('td,th').each((_, e) => { $(e).append(' '); });
  const value = copy.text().replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  if (preserveSpaces) return value.replace(/^\n+|\n+$/g, '');
  return value.split('\n').map(line => line.replace(/[\t ]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
export type Body = {
  text: string;
  codeBlocks: { language: string | null; text: string; quoted: boolean }[];
  quotes: { attribution: string; text: string }[];
  links: { url: string; text: string }[];
  media: { url: string; alt: string }[];
  extractionTruncated: boolean;
  hiddenLinks?: { detected: boolean; placeholders: number; destinationsReconstructed: false; authenticationNavigation?: { url: string; text: string; action: 'register' | 'login' }[]; authenticationNavigationOmitted?: number };
};
function hiddenReferences($: CheerioAPI, root: Selection, base: string) {
  const copy = root.clone();
  copy.find('pre,.bbc_code,div.code').remove();
  const authentication: { url: string; text: string; action: 'register' | 'login' }[] = [];
  copy.find('a[href]').each((_, element) => {
    const link = $(element), url = publicLink(link.attr('href'), base);
    if (!url) return;
    const parsed = new URL(url);
    if (parsed.origin !== ORIGIN) return;
    const action = new URLSearchParams(parsed.search.slice(1).replace(/;/g, '&')).get('action');
    const route = parsed.pathname.replace(/\/+$/, '').split('/').at(-1);
    const kind = action === 'register' || action === 'signup' || route === 'register' || route === 'signup' || route === 'registrarse' ? 'register' : action === 'login' || route === 'login' || route === 'ingresar' ? 'login' : null;
    if (!kind) return;
    authentication.push({ url, text: truncateUnicode(clean(link.text()), 300), action: kind });
    link.replaceWith(' UNDERC0DE_AUTH_' + (authentication.length - 1) + ' ');
  });
  const text = clean(copy.text()), excluded = new Set<string>();
  const recordNavigation = (register: string, login: string) => {
    const first = authentication[Number(register)], second = authentication[Number(login)];
    if (first?.action !== 'register' || second?.action !== 'login') return false;
    excluded.add(first.url); excluded.add(second.url); return true;
  };
  const english = /You are not allowed to view links\.?/gi;
  let placeholders = [...text.matchAll(english)].length;
  for (const match of text.matchAll(/You are not allowed to view links\.?\s*UNDERC0DE_AUTH_(\d+)\s*(?:or|o)\s*UNDERC0DE_AUTH_(\d+)/gi)) recordNavigation(match[1]!, match[2]!);
  // The Spanish template pairs this exact notice with auth anchors. Ordinary
  // membership prose, or an example in a code block, is not a locked citation.
  for (const match of text.matchAll(/Los enlaces son s[oó]lo para miembros\.?\s*UNDERC0DE_AUTH_(\d+)\s+o\s+UNDERC0DE_AUTH_(\d+)/gi)) {
    if (recordNavigation(match[1]!, match[2]!)) placeholders++;
  }
  const navigation = [...new Map(authentication.filter(link => excluded.has(link.url)).map(link => [link.url, link])).values()];
  return { placeholders, excluded, navigation };
}
export function parseBody(html: string, base: string): Body {
  const $ = load('<section id="body-root">' + html + '</section>'), root = $('#body-root');
  // Observed Underc0de template controls, outside the author's message content.
  root.children('.u0r[data-msg],.u0p4-bar,.u0-topic-tags,.u0ia-tag').remove();
  root.find('script,style,noscript,iframe,object,embed,form').remove();
  const hidden = hiddenReferences($, root, base);
  const links = new Map<string, { url: string; text: string }>();
  root.find('a[href]').each((_, e) => {
    if ($(e).parents('pre,.bbc_code,div.code').length || /You are not allowed to view links/i.test($(e).text())) return;
    const url = publicLink($(e).attr('href'), base);
    if (url && !hidden.excluded.has(url) && !links.has(url)) links.set(url, { url, text: truncateUnicode(clean($(e).text()), 300) });
  });
  const media = new Map<string, { url: string; alt: string }>();
  root.find('img[src]').each((_, e) => { const url = publicLink($(e).attr('src'), base); if (url) media.set(url, { url, alt: truncateUnicode($(e).attr('alt') ?? '', 300) }); });
  const codeBlocks: Body['codeBlocks'] = [];
  root.find('pre,.bbc_code,div.code').filter((_, e) => $(e).parents('pre,.bbc_code,div.code').length === 0).each((_, e) => {
    const el = $(e), classes = (el.attr('class') ?? '').split(/\s+/);
    const codeClasses = (el.find('code').first().attr('class') ?? '').split(/\s+/);
    const languageClass = [...classes, ...codeClasses].find(value => /^(?:language-|lang-)/.test(value));
    const language = languageClass?.replace(/^(?:language-|lang-)/, '') ?? classes.find(value => !['code', 'bbc_code', 'geshi', 'prettyprint', 'linenums', 'line-numbers'].includes(value)) ?? null;
    const content = el.clone();
    content.find('.line-numbers-rows,.u0lang,.code-toolbar,.toolbar,.copy-code,.copy-button,button,[aria-hidden="true"]').remove();
    const lines = el.is('pre') ? content.find('ol > li') : $();
    const code = content.find('code').first();
    const text = lines.length ? lines.map((_, li) => plain($, $(li), true)).get().join('\n') : plain($, code.length ? code : content, true);
    codeBlocks.push({ language, text, quoted: el.parents('div.quote,blockquote,.bbc_quote').length > 0 });
    el.replaceWith('\n[code block ' + codeBlocks.length + ']\n');
  });
  const quotes: Body['quotes'] = [];
  root.find('div.quote,blockquote,.bbc_quote').filter((_, e) => $(e).parents('div.quote,blockquote,.bbc_quote').length === 0).each((_, e) => {
    const el = $(e), header = el.prev('.quoteheader');
    quotes.push({ attribution: clean(header.text()), text: plain($, el) });
    header.remove(); el.replaceWith('\n[quote ' + quotes.length + ']\n');
  });
  root.find('img').each((_, e) => { const alt = $(e).attr('alt'); $(e).replaceWith(alt ? '[image: ' + alt + ']' : '[image]'); });
  return { text: plain($, root), codeBlocks: codeBlocks.slice(0, 50), quotes: quotes.slice(0, 50), links: [...links.values()].slice(0, 200), media: [...media.values()].slice(0, 50), extractionTruncated: codeBlocks.length > 50 || quotes.length > 50 || links.size > 200 || media.size > 50 || hidden.navigation.length > 20, hiddenLinks: { detected: hidden.placeholders > 0, placeholders: hidden.placeholders, destinationsReconstructed: false, ...(hidden.navigation.length ? { authenticationNavigation: hidden.navigation.slice(0, 20), authenticationNavigationOmitted: Math.max(0, hidden.navigation.length - 20) } : {}) } };
}
function numericCount(text: string): number | null { const digits = clean(text).replace(/[.,\s]/g, ''); return /^\d+$/.test(digits) && Number.isSafeInteger(Number(digits)) ? Number(digits) : null; }
function author($: CheerioAPI, area: Selection) {
  const displayed = (element: Selection) => {
    const copy = element.clone();
    copy.find('.smf_swaptip,.sr-only,.visually-hidden,[hidden],[aria-hidden="true"]').remove();
    copy.find('[style]').filter((_, e) => /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test($(e).attr('style') ?? '')).remove();
    return clean(copy.text());
  };
  const link = area.find('a[href*="action=profile"],a[href*="/profile/"],a[href*="/profiles/"],a.username,a[href*="/perfil/"]').filter((_, e) => displayed($(e)).length > 0).first();
  return { name: displayed(link) || displayed(area.find('.username,h4').first()) || null, profileUrl: publicLink(link.attr('href')) };
}
function pageError($: CheerioAPI): void {
  const title = clean($('title').text()).replace(/^[¡!¿?]+|[¡!¿?]+$/g, '');
  if (/^(?:Just a moment|Attention Required|Access denied)/i.test(title) && /cloudflare|challenge-platform|cf-chl/i.test($.html())) throw new ForumError('CHALLENGE_REQUIRED', 'The forum returned a verification page, not readable forum content.');
  if (!$('#forumposts .post_wrapper .inner').length && /^(?:Un error ha ocurrido|Se ha producido un error|Error|Iniciar sesi[oó]n|Ingresar)(?:\s*[-|].*)?\s*$/i.test(title)) {
    const message = clean($('.error,.errorbox,#fatal_error,.windowbg').first().text());
    if (/no est[aá]s autorizado|no tienes acceso/i.test(message)) throw new ForumError('ACCESS_DENIED', 'The forum denied access to this resource. It is not an empty result.');
    if (/no existe|fuera de tus l[ií]mites|no est[aá] disponible/i.test(message)) throw new ForumError('NOT_FOUND', 'The requested public board/topic is missing or inaccessible.');
    throw new ForumError('UPSTREAM_PAGE_ERROR', 'The forum returned an error or login page, not public forum content.');
  }
}
function topicLink(raw: string | undefined, base = FORUM_HOME) { try { const url = publicLink(raw, base); return url ? { url, ref: topicReference(url) } : null; } catch { return null; } }
function boardLink(raw: string | undefined, base = FORUM_HOME) { try { const url = publicLink(raw, base); return url ? { url, ref: boardReference(url) } : null; } catch { return null; } }
export type Pagination = { offset: number; pageSize: number; pageSizeSource: 'native_links' | 'fallback_unverified'; currentPage: number; lastPage: number; hasMore: boolean; nextOffset: number | null; previousOffset: number | null; source: 'native_navigation' | 'no_native_navigation'; totalItems: null; navigationFound: boolean };
export function pagination($: CheerioAPI, kind: 'board' | 'topic' | 'search', fallbackOffset = 0, pageSize = 20): Pagination {
  let container = $('.pagelinks,.pagesection .pagelinks,.pagination,.page_index').first();
  if (!container.length) container = $('a.navPages').first().parent();
  const currentText = clean(container.find('.current_page,.current').first().text()) || /\[\s*(\d+)\s*\]/.exec(clean(container.text()))?.[1] || clean(container.children('strong,b').first().text());
  const current = /^[1-9]\d*$/.test(currentText ?? '') ? Number(currentText) : null;
  const links: { page: number; start: number }[] = [];
  container.find('a[href]').each((_, e) => {
    const label = clean($(e).text()); if (!/^[1-9]\d*$/.test(label)) return;
    let start: number | null = null;
    try {
      const url = publicLink($(e).attr('href')); if (!url) return;
      if (kind === 'topic') start = topicReference(url).offset;
      else if (kind === 'board') start = boardReference(url).offset;
      else { const parsed = new URL(url); if (parsed.origin !== ORIGIN || parsed.pathname !== '/foro/index.php') return; const params = new URLSearchParams(parsed.search.slice(1).replace(/;/g, '&')); if (params.get('action') === 'search2' && /^\d+$/.test(params.get('start') ?? '0')) start = Number(params.get('start') ?? 0); }
    } catch { return; }
    if (start !== null && start <= 1_000_000) links.push({ page: Number(label), start });
  });
  const steps = links.filter(link => link.page > 1 && link.start > 0).map(link => link.start / (link.page - 1)).filter(step => Number.isInteger(step) && step > 0);
  const nativeStep = steps[0], reliable = nativeStep !== undefined && steps.every(step => step === nativeStep);
  if (reliable) pageSize = nativeStep;
  const currentPage = current ?? Math.floor(fallbackOffset / pageSize) + 1, lastPage = Math.max(currentPage, ...links.map(link => link.page));
  const start = current && reliable ? (currentPage - 1) * pageSize : fallbackOffset, navigationFound = container.length > 0 && (current !== null || links.length > 0);
  return { offset: start, pageSize, pageSizeSource: reliable ? 'native_links' : 'fallback_unverified', currentPage, lastPage, hasMore: currentPage < lastPage, nextOffset: currentPage < lastPage ? start + pageSize : null, previousOffset: start > 0 ? Math.max(0, start - pageSize) : null, source: navigationFound ? 'native_navigation' : 'no_native_navigation', totalItems: null, navigationFound };
}
export function parseBoards(html: string) {
  const $ = load(html); pageError($);
  const boards: { id: number | null; name: string; url: string; depth: number; category: string | null }[] = [], seen = new Set<string>();
  let category: string | null = null;
  const add = (raw: string | undefined, name: string, depth: number, group: string | null, nativeId: number | null = null) => {
    const link = boardLink(raw, FORUM_HOME + 'index.php'); if (!link || !name || seen.has(link.ref.path)) return;
    if (nativeId && link.ref.id && nativeId !== link.ref.id) throw new ForumError('PARSE_ERROR', 'The directory board ID conflicts with its native link.');
    seen.add(link.ref.path); boards.push({ id: nativeId ?? link.ref.id, name, url: ORIGIN + link.ref.path, depth, category: group });
  };
  // Current Underc0de/SMF 2.1 directory: one ID-bearing card per parent board.
  $('#boardindex_table [id^=board_]').filter((_, e) => /^board_[1-9]\d*$/.test($(e).attr('id') ?? '')).each((_, e) => {
    const row = $(e), subject = row.children('.info').children('a.subject').first();
    const group = clean(row.closest('.main_container').children('.cat_bar').first().text()) || null;
    const boardId = Number(row.attr('id')!.slice(6));
    if (!Number.isSafeInteger(boardId) || boardId > 2_147_483_647) return;
    add(subject.attr('href'), clean(subject.text()), 0, group, boardId);
    row.children('.children').find('a[href]').each((_, child) => { add($(child).attr('href'), clean($(child).text()), 1, group); });
  });
  if (boards.length) return boards;
  $('select[name=jumpto],select#jump_to').first().find('option').each((_, e) => {
    const value = $(e).attr('value') ?? '', text = clean($(e).text()), group = $(e).parent('optgroup').attr('label');
    if (/^#(?:\d+|c\d+)$/.test(value) || $(e).attr('disabled') !== undefined) { category = text; return; }
    const arrows = /^(=+)>/.exec(text)?.[1]?.length ?? 1;
    add(value, text.replace(/^=+>\s*/, ''), Math.floor((arrows - 1) / 2), group ?? category);
  });
  if (!boards.length) $('#boardindex_table .info > a, #boardindex_table .info .subject > a, .board_list .info .subject > a, .board_list .info h3 > a, .board_list .info h4 > a').each((_, e) => { add($(e).attr('href'), clean($(e).text()), 0, null); });
  if (!boards.length) throw new ForumError('PARSE_ERROR', 'Expected identifiable public board rows or a board jump-list. No boards are inferred from unrelated links.');
  return boards;
}
export type MachineProvenance = { aiStatus: 'labeled_ai' | 'unknown'; translationStatus: 'unknown'; classificationBasis: 'forum_ai_badge' | 'no_verified_machine_content_marker' };
const provenance = (ai: boolean): MachineProvenance => ({ aiStatus: ai ? 'labeled_ai' : 'unknown', translationStatus: 'unknown', classificationBasis: ai ? 'forum_ai_badge' : 'no_verified_machine_content_marker' });
export function parseBoard(html: string, sourceUrl: string, start = 0) {
  const $ = load(html); pageError($);
  const topics: { id: number | null; title: string; url: string; openingMessageId: number | null; author: ReturnType<typeof author>; replies: number | null; views: number | null; pinned: boolean; locked: boolean; provenance: MachineProvenance; lastPost: { date: ForumDate; author: ReturnType<typeof author>; url: string | null } }[] = [], seen = new Set<string>();
  $('#messageindex .topic_table tbody tr,#messageindex table.table_grid tbody tr,.topic_table tbody tr,#topic_container > [id^=topic_],#topic_container > .windowbg').each((_, row) => {
    const area = $(row), subject = area.find('.message_index_title,.subject').first(); if (!subject.length) return;
    let selected: ReturnType<typeof topicLink> = null, selectedText = '';
    subject.find('a[href]').each((_, e) => { if (selected) return; const candidate = topicLink($(e).attr('href'), sourceUrl); if (candidate && clean($(e).text())) { selected = candidate; selectedText = clean($(e).text()); } });
    const selectedLink = selected as ReturnType<typeof topicLink>; if (!selectedLink || seen.has(selectedLink.ref.path)) return; seen.add(selectedLink.ref.path);
    const last = area.find('.lastpost,.last_post').first(), stats = clean(area.find('.board_stats,.stats').text());
    const replies = /(?:Respuestas|Replies)\s*:\s*([\d.,\s]+)/i.exec(stats) ?? /([\d.,\s]+)\s*(?:Respuestas|Replies)/i.exec(stats), views = /(?:Vistas|Visitas|Views)\s*:\s*([\d.,\s]+)/i.exec(stats) ?? /([\d.,\s]+)\s*(?:Vistas|Visitas|Views)/i.exec(stats);
    const lastMessageLink = last.find('a[href]').filter((_, e) => ((candidate) => candidate !== null && candidate.ref.messageId !== null)(topicLink($(e).attr('href'), sourceUrl))).first();
    const date = clean(last.find('time').first().text()) || clean(lastMessageLink.text()) || clean(last.contents().filter((_, e) => e.type === 'text').text()) || clean(last.find('.smalltext').first().text());
    const icons = area.find('img').map((_, e) => ($(e).attr('src') ?? '') + ' ' + ($(e).attr('alt') ?? '')).get().join(' ');
    const opening = /^msg_([1-9]\d*)$/.exec(subject.find('[id^=msg_]').first().attr('id') ?? '');
    topics.push({ id: selectedLink.ref.id, title: selectedText, url: selectedLink.url, openingMessageId: opening && Number(opening[1]) <= 2_147_483_647 ? Number(opening[1]) : null, author: author($, area.find('.info').first().length ? area.find('.info').first() : subject), replies: replies ? numericCount(replies[1]!) : numericCount(area.find('.replies').text()), views: views ? numericCount(views[1]!) : numericCount(area.find('.views').text()), pinned: /(?:sticky|pinned|fijado)/i.test(area.attr('class') ?? '') || /sticky|pinned/i.test(icons), locked: /(?:locked|lock\.)/i.test(icons + ' ' + (area.attr('class') ?? '')), provenance: provenance(subject.find('.u0ia-chip[title="Generado por IA"]').length > 0), lastPost: { date: forumDate(date), author: author($, last), url: publicLink(lastMessageLink.attr('href'), sourceUrl) } });
  });
  if (!topics.length && !/No hay mensajes|No hay temas|Ning[uú]n tema|No topics/i.test($('#messageindex,#topic_container').text())) throw new ForumError('PARSE_ERROR', 'Expected identifiable native topic rows or an explicit empty-board marker.');
  return { title: clean($('title').text()), topics, pagination: pagination($, 'board', start), countSemantics: 'replies excludes the opening message; lastPost is not the original publication date' };
}
export type ParsedMessage = { id: number; url: string; ordinal: number | null; subject: string; author: ReturnType<typeof author>; published: ForumDate; modifiedRaw: string | null; body: Body; provenance: MachineProvenance };
export function parseTopic(html: string, sourceUrl: string, topicId: number | null, start = 0) {
  const $ = load(html); pageError($);
  const canonicalLink = publicLink($('link[rel=canonical]').attr('href'), sourceUrl), canonical = topicLink(canonicalLink ?? sourceUrl, sourceUrl);
  const metadataIds = new Set<number>();
  if (canonical?.ref.id) metadataIds.add(canonical.ref.id);
  $('input[name=topic]').filter((_, e) => $(e).parents('.inner,.post,.bbc_quote').length === 0).each((_, e) => { const value = $(e).attr('value'); if (/^[1-9]\d{0,9}$/.test(value ?? '') && Number(value) <= 2_147_483_647) metadataIds.add(Number(value)); });
  $('.post_wrapper .keyinfo a[href],.post_wrapper [id^=subject_] a[href]').each((_, e) => { const candidate = topicLink($(e).attr('href'), sourceUrl); if (candidate?.ref.id) metadataIds.add(candidate.ref.id); });
  if (metadataIds.size > 1 || topicId !== null && metadataIds.size > 0 && !metadataIds.has(topicId)) throw new ForumError('PARSE_ERROR', 'The returned page metadata does not consistently identify the requested topic.');
  const verifiedId = metadataIds.values().next().value ?? null;
  const messages: ParsedMessage[] = [], seen = new Set<number>();
  $('.post_wrapper .inner[id^=msg_],.post_wrapper .post[id^=msg],#forumposts .post[id^=msg_]').filter((_, e) => $(e).parents('.inner[id^=msg_],.post[id^=msg_]').length === 0).each((_, e) => {
    const body = $(e), container = body.closest('.post_wrapper'), area = container.length ? container : body.parent();
    const bodyMatch = /^msg_?([1-9]\d*)$/.exec(body.attr('id') ?? ''); if (!bodyMatch) return;
    const messageId = Number(bodyMatch[1]); if (messageId > 2_147_483_647 || seen.has(messageId)) return;
    const header = area.find('.keyinfo,[id^=subject_]').first();
    const links = header.find('a[href]').map((_, el) => ({ ...topicLink($(el).attr('href'), sourceUrl), text: clean($(el).text()) })).get();
    const exact = links.find(link => link.ref?.messageId === messageId && link.url && (!verifiedId || !link.ref.id || link.ref.id === verifiedId));
    let url = exact?.url;
    if (!url && canonical) url = ORIGIN + topicPath(canonical.url, 0, messageId);
    if (!url && verifiedId) url = ORIGIN + topicPath(verifiedId, 0, messageId);
    if (!url) return;
    seen.add(messageId);
    const stamp = clean(header.find('a.smalltext,time,.smalltext').first().text()), counter = header.find('.page_number').first(), ordinal = /(?:Respuesta|Reply)\s*#(\d+)/i.exec(stamp) ?? /#\s*(\d+)/.exec(clean(counter.text()));
    const modified = clean(area.find('.modified,.lastedit,[id^=modified_]').first().text());
    messages.push({ id: messageId, url, ordinal: ordinal ? Number(ordinal[1]) : counter.length > 0 && clean(counter.text()) === '' || /(?:«|^)\s*(?:en|on):/i.test(stamp) ? 0 : null, subject: exact?.text || clean(header.find('h5,h4,.subject').first().text()) || clean($('title').text()), author: author($, area.find('.poster').first()), published: forumDate(stamp), modifiedRaw: modified || null, body: parseBody(body.html() ?? '', sourceUrl), provenance: provenance(body.children('.u0ia-tag').filter((_, element) => /Generado por IA/i.test($(element).children('b').text())).length > 0) });
  });
  if (!messages.length) throw new ForumError('PARSE_ERROR', 'No attributable public messages with exact native message IDs were found. The topic may be inaccessible or its template may need a verified parser update.');
  const actual = messages[0]?.ordinal ?? start, nav = pagination($, 'topic', actual);
  const breadcrumb = $('.navigate_section,.breadcrumb,.breadcrumbs,.nav').first();
  let board: ReturnType<typeof boardLink> = null, boardName = '';
  breadcrumb.find('a[href]').each((_, e) => { const candidate = boardLink($(e).attr('href'), sourceUrl); if (candidate) { board = candidate; boardName = clean($(e).text()); } });
  const resolvedBoard = board as ReturnType<typeof boardLink>;
  return { id: verifiedId, title: clean($('title').text()), url: canonical ? ORIGIN + topicPath(canonical.url, 0, null) : sourceUrl, board: { id: resolvedBoard?.ref.id ?? null, name: boardName || null, url: resolvedBoard?.url ?? null }, messages, pagination: nav, coverage: { pageOnly: true, completeTopic: nav.navigationFound && nav.offset === 0 && !nav.hasMore, threadModel: 'flat_chronological' as const, replyParentsKnown: false, originalMessageIncluded: messages.some(message => message.ordinal === 0), timeZoneKnown: false, nativeTopicIdVerified: verifiedId !== null, machineContentClassification: 'forum_markers_only_unlabeled_unknown', hiddenLinksDetected: messages.some(message => message.body.hiddenLinks?.detected) } };
}
export function parseSearch(html: string, sourceUrl: string, start = 0) {
  const $ = load(html); pageError($);
  const nativeSearchForms = $('form[action]').filter((_, element) => {
    if ($(element).parents('#forumposts,.post,.inner,.list_posts,.bbc_quote,blockquote,.quote,pre,code').length) return false;
    try { const action = new URL($(element).attr('action')!, sourceUrl), query = new URLSearchParams(action.search.slice(1).replace(/;/g, '&')); return action.origin === ORIGIN && action.pathname === '/foro/index.php' && query.get('action') === 'search2'; } catch { return false; }
  });
  if (nativeSearchForms.find('input[name^="search_vv["]').length) throw new ForumError('SEARCH_VERIFICATION_REQUIRED', 'The forum requires normal search verification in this session. No CAPTCHA or verification question is solved automatically.');
  const results: { topicId: number | null; messageId: number | null; title: string; topicUrl: string; messageUrl: string | null; board: { id: number | null; name: string }; author: ReturnType<typeof author>; topicAuthor: ReturnType<typeof author>; topicPublished: ForumDate; messagePublished: null; snippet: string; snippetAvailable: boolean; snippetOnly: true }[] = [], seen = new Set<string>();
  $('#search_results .core_posts,#search_results .search_result,#search_results .windowbg,#search_results .windowbg2,.search_results_posts > .windowbg,.search_results_posts > .windowbg2,#search_results .topic_table tr').each((_, e) => {
    const card = $(e); if (card.parents('.core_posts,.search_result,.search_results_posts > .windowbg,.search_results_posts > .windowbg2').length) return;
    const details = card.find('.topic_details,.search_result_header,.subject').first(); if (!details.length) return;
    let selected: ReturnType<typeof topicLink> = null, title = '';
    details.find('a[href]').each((_, link) => { const candidate = topicLink($(link).attr('href'), sourceUrl); if (!selected && candidate && clean($(link).text())) { selected = candidate; title = clean($(link).text()); } });
    const selectedLink = selected as ReturnType<typeof topicLink>; if (!selectedLink || seen.has(selectedLink.url)) return; seen.add(selectedLink.url);
    let board: ReturnType<typeof boardLink> = null, boardName = '';
    details.find('a[href]').each((_, link) => { const candidate = boardLink($(link).attr('href'), sourceUrl); if (candidate) { board = candidate; boardName = clean($(link).text()); } });
    const boardResult = board as ReturnType<typeof boardLink>, snippet = card.find('.list_posts,.search_snippet,.search_snippet_area').first();
    results.push({ topicId: selectedLink.ref.id, messageId: selectedLink.ref.messageId, title, topicUrl: ORIGIN + topicPath(selectedLink.url, 0, null), messageUrl: selectedLink.ref.messageId ? selectedLink.url : null, board: { id: boardResult?.ref.id ?? null, name: boardName }, author: author($, details), topicAuthor: { name: null, profileUrl: null }, topicPublished: forumDate(''), messagePublished: null, snippet: plain($, snippet), snippetAvailable: snippet.length > 0, snippetOnly: true });
  });
  const noResults = results.length === 0 && /No se encontraron resultados|No se encontr[oó] ning[uú]n resultado|No results found/i.test($('#search_results,.errorbox,.information').text());
  if (!results.length && !noResults) throw new ForumError('SEARCH_UNAVAILABLE', 'The forum returned neither attributable search results nor an explicit no-results marker. Search may require a session, be throttled or use an unsupported template.');
  return { results, noResults, pagination: pagination($, 'search', start), coverage: { exhaustive: false, nativeResultCapKnown: false, snippetsOnly: true, totalMatches: null, note: 'Search dates/author semantics are not assumed from a different SMF installation. Read exact messages for attributable author/date evidence. Native navigation does not prove exhaustive corpus coverage.' } };
}
export function parseFeed(xml: string) {
  const $ = load(xml, { xmlMode: true });
  if (!$('rss > channel').length) throw new ForumError('PARSE_ERROR', 'Expected a public RSS 2.0 feed, not an HTML or error page.');
  const items = $('channel > item').map((_, e) => {
    const el = $(e), candidate = topicLink(el.children('link').text()); if (!candidate) return null;
    const rawDate = el.children('pubDate').text();
    return {
      title: el.children('title').text(), url: candidate.url, topicId: candidate.ref.id, messageId: candidate.ref.messageId,
      publishedRaw: rawDate, publishedAt: Number.isFinite(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : null,
      sourceBody: {
        kind: 'rss_excerpt', complete: null, completeness: 'unknown', localWindowScope: 'received_rss_description',
        recovery: {
          tool: 'read_post',
          arguments: candidate.ref.messageId === null ? { topic: candidate.url } : { topic: candidate.ref.id ?? candidate.url, messageId: candidate.ref.messageId },
          exactMessage: candidate.ref.messageId !== null,
        },
      },
      provenance: provenance(false),
      body: parseBody(el.children('description').text(), candidate.url),
    };
  }).get();
  return { items, coverage: { exhaustive: false, recentWindowOnly: true, sourceBodiesMayBeAbbreviated: true, localTruncationScope: 'received_rss_descriptions', note: 'RSS is a recent message window, not full-text search or complete topic history. Individual descriptions can abbreviate original messages even when local contentTruncated is false. Follow each item sourceBody.recovery for the original message and its original provenance markers.' } };
}
