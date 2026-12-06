import test from 'node:test';
import assert from 'node:assert/strict';
import { forumDate, parseBody, parseBoard, parseBoards, parseFeed, parseSearch, parseTopic } from '../src/parser.js';

// Synthetic SMF-style template fixtures. Live compatibility must be checked separately.
const home = 'https://underc0de.org/foro/', topic = home + 'web-security/synthetic-topic/';
const profile = home + 'index.php?action=profile;u=1';
function shell(content: string, title = 'Synthetic forum topic'): string { return '<!doctype html><html><head><title>' + title + '</title><link rel="canonical" href="' + topic + '"></head><body>' + content + '</body></html>'; }
function message(messageId = 1001, ordinal = 0, body = 'Synthetic message body', topicId = 101): string {
  return `<div class="post_wrapper"><div class="poster"><h4><a href="${profile}">Researcher</a></h4><div>signature outside body</div></div><div class="postarea"><div class="keyinfo"><h5 id="subject_${messageId}"><a href="${home}index.php?topic=${topicId}.msg${messageId}#msg${messageId}">Synthetic subject</a></h5><div class="smalltext">« ${ordinal ? 'Respuesta #' + ordinal + ' en:' : 'en:'} Diciembre 01, 2020, 12:30:00 AM »</div></div><div class="post"><div class="inner" id="msg_${messageId}">${body}</div></div><div class="modified">Última modificación: Diciembre 02, 2020</div></div></div>`;
}
function navigation(kind: 'topic' | 'board' | 'search', current: number, pages: number[], step = 20): string {
  return '<div class="pagesection"><div class="pagelinks"><strong>' + current + '</strong> ' + pages.map(page => '<a class="navPages" href="' + (kind === 'topic' ? topic + (page > 1 ? (page - 1) * step + '/' : '') : kind === 'board' ? home + 'web-security/' + (page > 1 ? (page - 1) * step + '/' : '') : home + 'index.php?action=search2;search=xss;start=' + (page - 1) * step) + '">' + page + '</a>').join(' ') + '</div></div>';
}
function boardRow(): string {
  return `<tr class="sticky"><td class="subject"><a href="${topic}">Synthetic XSS topic</a><div class="smalltext">Iniciado por <a href="${profile}">Researcher</a></div></td><td class="stats">8 Respuestas<br>57.477 Vistas</td><td class="lastpost"><time>13 Diciembre 2025, 22:23</time><a href="${profile}">Researcher</a><a href="${topic}msg1002/">Último mensaje</a></td></tr>`;
}
function searchCard(snippet = 'Synthetic XSS excerpt', includeSnippet = true): string {
  return `<div class="windowbg core_posts"><div class="topic_details"><h5><a href="${topic}msg1001/">Synthetic result</a></h5><span>por <a href="${profile}">Researcher</a> en <a href="${home}web-security/">Web security</a> Diciembre 01, 2020</span></div>${includeSnippet ? '<div class="list_posts">' + snippet + '</div>' : ''}</div>`;
}
test('Spanish/English dates preserve raw timestamps and never invent a timezone', () => {
  assert.equal(forumDate('« Respuesta #40 en: 18 Octubre 2009, 23:13 pm »').localDateTime, '2009-10-18T23:13:00');
  assert.equal(forumDate('Diciembre 01, 2020, 12:30:00 AM').localDateTime, '2020-12-01T00:30:00');
  assert.equal(forumDate('December 01, 2020, 01:30:00 PM').localDateTime, '2020-12-01T13:30:00');
  assert.equal(forumDate('Hoy a las 10:00').localDateTime, null);
  assert.equal(forumDate('31 Febrero 2020, 10:00').localDateTime, null);
  assert.equal(forumDate('18 Octubre 2009, 99:00').localDateTime, null);
  assert.equal(forumDate('18 Octubre 2009, 23:13').timeZone, null);
});
test('messages preserve exact native IDs and keep signatures outside the body', () => {
  const html = shell('<div class="navigate_section"><a href="' + home + 'index.php?board=7.0">Web security</a></div><div id="forumposts">' + message() + message(1002, 1) + '</div>');
  const result = parseTopic(html, topic, null);
  assert.equal(result.id, 101); assert.deepEqual(result.messages.map(item => item.id), [1001, 1002]);
  assert.deepEqual(result.messages.map(item => item.ordinal), [0, 1]);
  assert.equal(result.messages[0]?.author.name, 'Researcher'); assert.equal(result.messages[0]?.body.text, 'Synthetic message body');
  assert.doesNotMatch(result.messages[0]!.body.text, /signature/); assert.match(result.messages[0]!.modifiedRaw!, /Última modificación/);
  assert.equal(result.board.id, 7); assert.equal(result.coverage.originalMessageIncluded, true);
  assert.equal(result.coverage.completeTopic, false); assert.equal(result.coverage.replyParentsKnown, false);
});
test('later page position derives from native links and original reply ordinals', () => {
  const result = parseTopic(shell(navigation('topic', 3, [1,2,4]) + message(1041,40) + message(1042,41)), topic + 'msg1041/', 101);
  assert.equal(result.pagination.offset, 40); assert.equal(result.pagination.nextOffset, 60);
  assert.equal(result.pagination.pageSizeSource, 'native_links'); assert.equal(result.coverage.originalMessageIncluded, false);
});
test('slug-only topic identities stay null until native metadata establishes an ID', () => {
  const html = shell(message().replaceAll(home + 'index.php?topic=101.msg1001#msg1001', topic + 'msg1001/'));
  const result = parseTopic(html, topic, null);
  assert.equal(result.id, null); assert.equal(result.messages[0]?.id, 1001); assert.equal(result.coverage.nativeTopicIdVerified, false);
  assert.equal(result.messages[0]?.provenance.aiStatus, 'unknown'); assert.equal(result.messages[0]?.provenance.translationStatus, 'unknown');
});
test('wrong topic metadata, missing bodies and error/challenge shells fail closed', () => {
  assert.throws(() => parseTopic(shell(message()), topic, 999), {code:'PARSE_ERROR'});
  assert.throws(() => parseTopic(shell('<div>Loading…</div>'), topic, null), {code:'PARSE_ERROR'});
  assert.throws(() => parseTopic(shell('<div class="error">El tema no existe</div>', 'Un error ha ocurrido'), topic, null), {code:'NOT_FOUND'});
  assert.throws(() => parseTopic(shell('<script src="/cdn-cgi/challenge-platform/"></script>', 'Just a moment…'), topic, null), {code:'CHALLENGE_REQUIRED'});
});
test('body extraction preserves code indentation and quote provenance while removing active markup', () => {
  const body = parseBody('<p>Own response</p><script>danger()</script><iframe src="https://evil.test"></iframe><div class="quoteheader">Cita de: Earlier author</div><blockquote class="bbc_quote">Earlier claim<pre class="language-python">if ready:\n    run()</pre></blockquote><pre class="javascript geshi">const x = &quot;inert&quot;;<br>return x;</pre><p>Conclusion</p><a href="javascript:alert(1)">bad scheme</a><a href="https://owasp.org/">Reference</a><a href="https://owasp.org/">Duplicate</a><img src="https://example.test/image.png" alt="Screenshot">', topic);
  assert.match(body.text,/Own response/); assert.match(body.text,/\[quote 1\]/); assert.doesNotMatch(body.text,/danger\(\)|Earlier claim|const x/);
  assert.equal(body.quotes[0]?.attribution,'Cita de: Earlier author');
  assert.equal(body.codeBlocks[0]?.text,'if ready:\n    run()'); assert.deepEqual(body.codeBlocks.map(block=>block.quoted),[true,false]);
  assert.deepEqual(body.links.map(link=>link.url),['https://owasp.org/']);
  assert.deepEqual(body.media,[{url:'https://example.test/image.png',alt:'Screenshot'}]);
});
test('hidden-link placeholder text is reported without reconstructing destinations', () => {
  const body = parseBody('<p>You are not allowed to view links. Register or Login</p>', topic);
  assert.deepEqual(body.hiddenLinks,{detected:true,placeholders:1,destinationsReconstructed:false}); assert.deepEqual(body.links,[]);
});
test('bounded body extraction declares truncation instead of silently claiming completeness', () => {
  const body=parseBody(Array.from({length:205},(_,index)=>'<a href="https://example.test/'+index+'">ref</a>').join(''),topic);
  assert.equal(body.links.length,200); assert.equal(body.extractionTruncated,true);
});
test('board listing retains slug-only topics and ignores links outside native rows', () => {
  const result=parseBoard(shell('<a href="'+topic+'">unrelated banner</a>'+navigation('board',1,[2,3])+'<div id="messageindex"><table class="topic_table"><tbody>'+boardRow()+boardRow()+'</tbody></table></div>'),'https://underc0de.org/foro/web-security/');
  assert.equal(result.topics.length,1); assert.equal(result.topics[0]?.id,null); assert.equal(result.topics[0]?.replies,8); assert.equal(result.topics[0]?.views,57477);
  assert.equal(result.topics[0]?.pinned,true); assert.equal(result.topics[0]?.lastPost.date.localDateTime,'2025-12-13T22:23:00');
  assert.equal(result.pagination.nextOffset,20); assert.match(result.countSemantics,/not the original publication date/);
});
test('board parser requires real rows or an explicit native empty marker', () => {
  assert.throws(()=>parseBoard(shell(''),home+'web-security/'),{code:'PARSE_ERROR'});
  assert.equal(parseBoard(shell('<div id="messageindex">No hay temas</div>'),home+'web-security/').topics.length,0);
});
test('board jump-list discovery preserves hierarchy without unrelated banner links', () => {
  const result=parseBoards(shell('<a href="'+home+'irrelevant/">banner</a><select name="jumpto"><option value="#2">Seguridad</option><option value="?board=7.0"> =&gt; Hacking</option><option value="?board=8.0"> ===&gt; Web</option><option value="'+home+'web-security/"> =====&gt; Slug board</option><option value="?action=logout">Logout</option></select>'));
  assert.deepEqual(result.map(item=>[item.id,item.name,item.depth]),[[7,'Hacking',0],[8,'Web',1],[null,'Slug board',2]]);
  assert.ok(result.every(item=>item.category==='Seguridad')); assert.throws(()=>parseBoards(shell('no board template')),{code:'PARSE_ERROR'});
});
test('search retains slug-only results and does not invent unknown author/date semantics', () => {
  const result=parseSearch(shell('<div id="search_results">'+navigation('search',1,[2])+searchCard()+'</div>'),home+'index.php?action=search2;search=xss');
  assert.equal(result.results.length,1); assert.equal(result.results[0]?.topicId,null); assert.equal(result.results[0]?.messageId,1001);
  assert.equal(result.results[0]?.topicUrl,topic); assert.equal(result.results[0]?.messageUrl,topic+'msg1001/');
  assert.equal(result.results[0]?.author.name,'Researcher'); assert.equal(result.results[0]?.topicAuthor.name,null);
  assert.equal(result.results[0]?.topicPublished.localDateTime,null); assert.equal(result.results[0]?.messagePublished,null);
  assert.equal(result.pagination.nextOffset,20); assert.equal(result.coverage.exhaustive,false);
});
test('snippetless results and quoted no-results text remain successful matches', () => {
  assert.equal(parseSearch(shell('<div id="search_results">'+searchCard('',false)+'</div>'),home).results[0]?.snippetAvailable,false);
  assert.equal(parseSearch(shell('<div id="search_results">'+searchCard('No se encontraron resultados')+'</div>'),home).noResults,false);
});
test('search distinguishes explicit no matches from access, throttling and markup failures', () => {
  const empty=parseSearch(shell('<div id="search_results">No se encontraron resultados</div>'),home); assert.equal(empty.noResults,true); assert.deepEqual(empty.results,[]);
  assert.throws(()=>parseSearch(shell('<div>Debes esperar antes de realizar otra búsqueda</div>'),home),{code:'SEARCH_UNAVAILABLE'});
  assert.throws(()=>parseSearch(shell('<div>login form</div>','Ingresar'),home),{code:'UPSTREAM_PAGE_ERROR'});
});
test('RSS retains slug/exact-message references without assuming native topic ID', () => {
  const xml='<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title><item><title>Synthetic item</title><link>'+topic+'msg1001/</link><pubDate>Mon, 20 Oct 2025 10:00:00 +0200</pubDate><description><![CDATA[<p>Feed body</p><a href="https://owasp.org/">Reference</a>]]></description></item></channel></rss>';
  const result=parseFeed(xml); assert.equal(result.items.length,1); assert.equal(result.items[0]?.topicId,null); assert.equal(result.items[0]?.messageId,1001);
  assert.equal(result.items[0]?.publishedAt,'2025-10-20T08:00:00.000Z'); assert.equal(result.coverage.recentWindowOnly,true);
  assert.throws(()=>parseFeed(shell('HTML shell')),{code:'PARSE_ERROR'});
});

// Minimal authored fixtures reflecting template structures observed on 2026-12-06.
test('current directory cards establish native parent IDs while child slugs stay explicit', () => {
  const html=shell('<div id="boardindex_table"><div class="main_container"><div class="cat_bar"><h2 class="catbg">Security category</h2></div><div id="category_3_boards"><div id="board_7" class="up_contain"><div class="info"><a class="subject mobile_subject" id="b7" href="'+home+'web-security/">Synthetic web board</a></div><div class="children"><p><span><a href="'+home+'synthetic-child/">Synthetic child</a></span></p></div></div></div></div></div>');
  assert.deepEqual(parseBoards(html).map(board=>({id:board.id,depth:board.depth,category:board.category})),[{id:7,depth:0,category:'Security category'},{id:null,depth:1,category:'Security category'}]);
});
test('current board cards parse label-first statistics exact opening IDs and template AI badges', () => {
  const html=shell('<div id="topic_container"><div class="windowbg sticky"><div class="info info_block"><div><div class="message_index_title"><span><span id="msg_1001"><a href="'+topic+'">Synthetic topic</a><span class="u0ia-chip" title="Generado por IA">IA</span></span></span></div><p>Iniciado por <a href="'+profile+'">Researcher</a></p></div></div><div class="board_stats"><p>Respuestas: 1<br>Vistas: 22,368</p></div><div class="lastpost"><p><a href="'+topic+'#msg1002">Septiembre 22, 2021, 11:51:28 AM</a><br>por <a href="'+profile+'">Researcher</a></p></div></div></div>');
  const item=parseBoard(html,home+'web-security/').topics[0]!;
  assert.equal(item.id,null); assert.equal(item.openingMessageId,1001); assert.equal(item.replies,1); assert.equal(item.views,22368);
  assert.equal(item.author.name,'Researcher'); assert.equal(item.provenance.aiStatus,'labeled_ai'); assert.equal(item.lastPost.date.localDateTime,'2021-09-22T11:51:28');
});
test('current message headers preserve exact msg lookup dates counter and machine label', () => {
  const post=(messageId:number,counter:string,marker:string)=>'<div class="post_wrapper"><div class="poster"><ul><li class="poster-name"><h4><a href="'+profile+'">Synthetic author</a></h4></li></ul></div><div class="postarea"><div class="keyinfo"><div class="subject_title" id="subject_'+messageId+'"><a href="'+home+'index.php?msg='+messageId+'">Synthetic title</a></div><h5><a class="smalltext" href="'+home+'index.php?msg='+messageId+'">Diciembre 10, 2015, 01:10:21 AM</a><span class="page_number">'+counter+'</span><span id="modified_'+messageId+'" class="smalltext modified"></span></h5></div><div class="post"><div class="inner" id="msg_'+messageId+'">'+marker+'<div class="u0-topic-tags"><a href="'+home+'tema/security/">#security</a></div><p>Authored synthetic content</p><div class="u0r" data-msg="'+messageId+'"><button>react</button></div><div class="u0p4-bar"><a href="https://wa.me/">WhatsApp</a><a href="https://t.me/">Telegram</a></div></div></div></div></div>';
  const html=shell('<form><input name="topic" type="hidden" value="101"></form><div id="forumposts">'+post(1001,'','<div class="u0ia-tag"><span>robot</span><b>Generado por IA</b> · synthetic disclaimer</div>')+post(1002,'#1','')+'</div>');
  const result=parseTopic(html,topic,101); assert.deepEqual(result.messages.map(message=>message.ordinal),[0,1]);
  assert.equal(result.messages[0]?.url,home+'index.php?msg=1001'); assert.equal(result.messages[0]?.published.localDateTime,'2015-12-10T01:10:21');
  assert.equal(result.messages[0]?.provenance.aiStatus,'labeled_ai'); assert.equal(result.messages[1]?.provenance.aiStatus,'unknown');
  assert.equal(result.messages[0]?.body.text,'Authored synthetic content'); assert.deepEqual(result.messages[0]?.body.links,[]);
});
test('current Prism code language comes from its code element rather than line-number UI', () => {
  const body=parseBody('<pre class="line-numbers"><code class="language-yaml">service:\n  port: 80</code></pre>',topic);
  assert.equal(body.codeBlocks[0]?.language,'yaml'); assert.equal(body.codeBlocks[0]?.text,'service:\n  port: 80');
});
test('native guest verification controls produce a typed restriction without solving or false emptiness', () => {
  const form='<form action="'+home+'index.php?action=search2" method="post"><input name="search"><input name="search_vv[q][4]"></form>';
  assert.throws(()=>parseSearch(shell(form),home+'index.php?action=search'),{code:'SEARCH_VERIFICATION_REQUIRED'});
  assert.throws(()=>parseTopic(shell('<div class="errorbox">No estás autorizado para entrar a esta sección</div>','¡Un error ha ocurrido!'),topic,null),{code:'ACCESS_DENIED'});
});
