import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard, parseBody, parseFeed } from '../src/parser.js';
import { ForumClient, bodyWindow } from '../src/forum.js';

const home = 'https://underc0de.org/foro/';
const topic = home + 'seguridad-en-servidores/service-mesh/';
const profile = home + 'profile/Underc0de%20IA/';

// This structure and its trailing sibling badge were captured in audit F02.
const observedCode = `<pre class="line-numbers language-yaml" tabindex="0" id="code-169391-1"><code class="language-yaml"><span class="token comment"># Pseudoconfiguración: solo el servicio 'frontend'</span>
<span class="token comment"># puede llamar a 'pagos' y únicamente por el método POST</span>
<span class="token key atrule">regla</span><span class="token punctuation">:</span>
  <span class="token key atrule">destino</span><span class="token punctuation">:</span> pagos
  <span class="token key atrule">permitir</span><span class="token punctuation">:</span>
    <span class="token punctuation">-</span> <span class="token key atrule">origen</span><span class="token punctuation">:</span> frontend
      <span class="token key atrule">metodos</span><span class="token punctuation">:</span> <span class="token punctuation">[</span>POST<span class="token punctuation">]</span>
  <span class="token key atrule">por_defecto</span><span class="token punctuation">:</span> denegar
<span aria-hidden="true" class="line-numbers-rows"><span>1</span><span>2</span></span></code><span class="u0lang">yaml</span></pre>`;
const sourceCode = "# Pseudoconfiguración: solo el servicio 'frontend'\n# puede llamar a 'pagos' y únicamente por el método POST\nregla:\n  destino: pagos\n  permitir:\n    - origen: frontend\n      metodos: [POST]\n  por_defecto: denegar";
// The actual Spanish template uses action=signup, unlike older SMF register.
const locked = `<span>Los enlaces son solo para miembros. <a href="${home}index.php?action=signup">Registrate</a> o <a href="${home}index.php?action=login">iniciá sesión</a></span>`;

function board(author: string) {
  return `<html><title>Board</title><body><div id="topic_container"><div class="windowbg"><div class="info"><div class="message_index_title"><span id="msg_169391"><a href="${topic}">Service mesh</a><span class="u0ia-chip" title="Generado por IA">IA</span></span></div><p>Iniciado por <a href="${profile}">${author}</a></p></div><div class="lastpost"><a href="${topic}msg169392/">Diciembre 06, 2026, 10:00</a><a href="${profile}">${author}</a></div></div></div></body></html>`;
}
function message(content: string) {
  return `<html><title>Service mesh</title><body><input name="topic" value="56418"><div id="forumposts"><div class="post_wrapper"><div class="poster"><h4><a href="${profile}">Underc0de IA</a></h4></div><div class="postarea"><div class="keyinfo"><h5><a href="${home}index.php?topic=56418.msg169391#msg169391">Service mesh</a></h5><div class="smalltext">Diciembre 06, 2026, 10:00</div></div><div class="inner" id="msg_169391"><div class="u0ia-tag"><b>Generado por IA</b></div>${content}</div></div></div></div></body></html>`;
}
function feed(description: string, link = topic + 'msg169391/') {
  return `<rss version="2.0"><channel><item><title>Service mesh</title><link>${link.replaceAll('&', '&amp;')}</link><pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[${description}]]></description></item></channel></rss>`;
}
function client(html: string) {
  return new ForumClient({ get: async () => ({ html, sourceUrl: topic, fetchedAt: '2026-12-06T10:00:00Z', cacheHit: false, encoding: 'utf-8' as const }), status: () => ({}) });
}

test('F01 observed profile tooltip is excluded without changing author URLs or AI markers', () => {
  const item = parseBoard(board('Underc0de IA<span class="smf_swaptip" style="display: none;">Ver el perfil de Underc0de IA</span>'), home + 'seguridad-en-servidores/').topics[0]!;
  assert.equal(item.author.name, 'Underc0de IA');
  assert.equal(item.lastPost.author.name, 'Underc0de IA');
  assert.equal(item.author.profileUrl, profile);
  assert.equal(item.provenance.aiStatus, 'labeled_ai');
});

test('F01 visible nested formatting survives removal of hidden and accessibility-only descendants', () => {
  for (const [markup, expected] of [
    ['EPSILON<span class="smf_swaptip">Ver el perfil de EPSILON</span>', 'EPSILON'],
    ['<strong>Nes<span>ted</span></strong> Name<span hidden>tooltip</span><span class="sr-only">profile</span><span style="visibility: hidden">hidden</span><span aria-hidden="true">icon</span>', 'Nested Name'],
    ['Ver el perfil de Someone', 'Ver el perfil de Someone'],
  ]) assert.equal(parseBoard(board(markup!), home + 'seguridad-en-servidores/').topics[0]!.author.name, expected);
});

test('F02 captured Prism code excludes line-number rows and sibling language badge', () => {
  const body = parseBody(observedCode, topic);
  assert.deepEqual(body.codeBlocks, [{ language: 'yaml', quoted: false, text: sourceCode }]);
  assert.doesNotMatch(body.text, /yaml|denegar/);
});

test('F02 plain pre, highlighted nested spans, ordered lines, and quotations remain supported', () => {
  const body = parseBody('<pre>  plain\n    text</pre><pre><code class="language-js"><span class="token keyword">const</span> x = 1;<button>copy</button><span class="copy-code">Copy</span><span class="toolbar">toolbar</span></code><span class="u0lang">js</span></pre><pre><ol><li><code><span>first</span></code></li><li><code>  second</code></li></ol></pre><div class="quoteheader">Cita de: Original</div><blockquote>' + observedCode + '</blockquote>', topic);
  assert.deepEqual(body.codeBlocks.map(block => block.text), ['  plain\n    text', 'const x = 1;', 'first\n  second', sourceCode]);
  assert.deepEqual(body.codeBlocks.map(block => block.quoted), [false, false, false, true]);
  assert.equal(body.quotes[0]!.attribution, 'Cita de: Original');
});

test('F02 original code reconstructs exactly through read_post contentOffset windows', async () => {
  const content = '<p>Before source</p>' + observedCode + '<p>After source</p>';
  const expected = parseBody(content, topic);
  const reader = client(message(content));
  let offset = 0, recovered = '';
  for (let windows = 0; windows < 10; windows++) {
    const result = await reader.readPost({ topic: 56418, messageId: 169391, maxContentChars: 100, contentOffset: offset });
    const body = result.message.body;
    recovered += body.text + body.codeBlocks.map(block => block.text).join('') + body.quotes.map(quote => quote.text).join('');
    if (body.coverage.nextContentOffset === null) break;
    assert.ok(body.coverage.nextContentOffset > offset);
    offset = body.coverage.nextContentOffset;
  }
  assert.equal(recovered, expected.text + sourceCode);
  assert.equal(recovered.endsWith('denegar'), true);
});

test('F03 untruncated RSS descriptions explicitly leave original completeness and AI attribution unknown', async () => {
  const excerpt = 'x'.repeat(98) + '...';
  const result = await client(feed(excerpt)).recentPosts({ maxContentChars: 1000 });
  const item = result.items[0]!;
  assert.equal(item.body.coverage.contentCharactersTotal, 101);
  assert.equal(item.body.coverage.contentTruncated, false);
  assert.equal(item.body.coverage.nextContentOffset, null);
  assert.equal(item.sourceBody.kind, 'rss_excerpt');
  assert.equal(item.sourceBody.complete, null);
  assert.equal(item.sourceBody.completeness, 'unknown');
  assert.equal(item.sourceBody.localWindowScope, 'received_rss_description');
  assert.equal(item.provenance.aiStatus, 'unknown');
  assert.equal(result.coverage.sourceBodiesMayBeAbbreviated, true);
  assert.equal(result.coverage.localTruncationScope, 'received_rss_descriptions');
});

test('F03 RSS recovery keeps numeric, friendly, and message-only coordinates without inventing topic IDs', () => {
  for (const [link, topicId, recovery] of [
    [home + 'index.php?topic=56418.msg169391#msg169391', 56418, { topic: 56418, messageId: 169391 }],
    [topic + 'msg169391/', null, { topic: topic + 'msg169391/', messageId: 169391 }],
    [home + 'index.php?msg=169391', null, { topic: home + 'index.php?msg=169391', messageId: 169391 }],
  ] as const) {
    const item = parseFeed(feed('short excerpt', link)).items[0]!;
    assert.equal(item.topicId, topicId);
    assert.deepEqual(item.sourceBody.recovery, { tool: 'read_post', arguments: recovery, exactMessage: true });
  }
  const ordinary = parseFeed(feed('unmarked excerpt', topic)).items[0]!;
  assert.deepEqual(ordinary.sourceBody.recovery, { tool: 'read_post', arguments: { topic }, exactMessage: false });
});

test('F03 original-message recovery retains its explicit AI marker independently from RSS', async () => {
  const item = parseFeed(feed('Abbreviated comunica...')).items[0]!;
  const result = await client(message('<p>' + 'x'.repeat(3000) + '</p>')).readPost(item.sourceBody.recovery.arguments);
  assert.equal(item.provenance.aiStatus, 'unknown');
  assert.equal(result.message.provenance.aiStatus, 'labeled_ai');
  assert.equal(result.message.body.text.length, 3000);
});

test('F03 local clipping remains independent from unknown original completeness', () => {
  const item = parseFeed(feed('x'.repeat(2022))).items[0]!;
  const body = bodyWindow(item.body, 100);
  assert.equal(body.coverage.nextContentOffset, 100);
  assert.equal(body.coverage.contentTruncated, true);
  assert.equal(item.sourceBody.complete, null);
});

test('F07 observed Spanish placeholders count unavailable destinations while excluding auth navigation from citations', () => {
  const body = parseBody(locked.repeat(3) + '<a href="https://owasp.org/">Visible source</a>', topic);
  assert.equal(body.hiddenLinks!.detected, true);
  assert.equal(body.hiddenLinks!.placeholders, 3);
  assert.equal(body.hiddenLinks!.destinationsReconstructed, false);
  assert.deepEqual(body.links, [{ url: 'https://owasp.org/', text: 'Visible source' }]);
  assert.deepEqual(body.hiddenLinks!.authenticationNavigation, [
    { url: home + 'index.php?action=signup', text: 'Registrate', action: 'register' },
    { url: home + 'index.php?action=login', text: 'iniciá sesión', action: 'login' },
  ]);
});

test('F07 current signup and legacy register actions both identify Spanish locked citations', () => {
  for (const action of ['signup', 'register']) {
    const body = parseBody(locked.replace('action=signup', 'action=' + action), topic);
    assert.equal(body.hiddenLinks!.placeholders, 1);
    assert.equal(body.hiddenLinks!.authenticationNavigation![0]!.action, 'register');
    assert.equal(body.hiddenLinks!.authenticationNavigation![0]!.url, home + 'index.php?action=' + action);
    assert.deepEqual(body.links, []);
  }
});

test('F07 English notice and anchored authentication navigation remain supported', () => {
  const plain = parseBody('<p>You are not allowed to view links. Register or Login</p>', topic);
  assert.deepEqual(plain.hiddenLinks, { detected: true, placeholders: 1, destinationsReconstructed: false });
  const anchored = parseBody('<p>You are not allowed to view links. <a href="' + home + 'register/">Register</a> or <a href="' + home + 'login/">Login</a></p>', topic);
  assert.equal(anchored.hiddenLinks!.placeholders, 1);
  assert.equal(anchored.hiddenLinks!.authenticationNavigation!.length, 2);
  assert.deepEqual(anchored.links, []);
});

test('F07 ordinary membership prose and code examples do not fabricate missing citations', () => {
  for (const html of [
    '<p>Los enlaces son solo para miembros. Registrate o iniciá sesión</p>',
    '<p>Los miembros pueden publicar enlaces.</p><a href="' + home + 'login/">Login</a>',
    '<p>Los enlaces son solo para miembros.</p><a href="https://example.test/register">Registrate</a> o <a href="https://example.test/login">iniciá sesión</a>',
    '<pre><code>You are not allowed to view links. Register or Login</code></pre>',
    '<pre>' + locked + '</pre>',
  ]) assert.equal(parseBody(html, topic).hiddenLinks!.detected, false);
});

test('F07 reference extraction never substitutes authentication actions for locked destinations', async () => {
  const result = await client(message(locked)).extractReferences({ topic: 56418 });
  assert.deepEqual(result.items, []);
});
