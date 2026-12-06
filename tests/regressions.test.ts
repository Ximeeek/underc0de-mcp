import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard, parseBody, parseTopic } from '../src/parser.js';

// Synthetic regression fixtures; no copied forum content or inferred production IDs.
test('native page offsets derive from observed links instead of a different forum default', () => {
  const html='<title>Board</title><div class="pagelinks"><strong>1</strong><a href="https://underc0de.org/foro/web-security/60/">2</a><a href="https://underc0de.org/foro/web-security/120/">3</a></div><div id="messageindex">No hay temas</div>';
  const result=parseBoard(html,'https://underc0de.org/foro/web-security/');
  assert.equal(result.pagination.nextOffset,60); assert.equal(result.pagination.pageSize,60); assert.equal(result.pagination.pageSizeSource,'native_links');
});
test('code syntax documentation links do not crowd genuine author reference links', () => {
  const body=parseBody('<pre class="html4strict geshi"><a href="http://example.test/tag/a">&lt;a&gt;</a></pre><a href="https://owasp.org/">reference</a>','https://underc0de.org/foro/');
  assert.equal(body.codeBlocks[0]?.text,'<a>'); assert.deepEqual(body.links.map(item=>item.url),['https://owasp.org/']);
});
test('AI words or account-like strings inside a human message do not establish generated provenance', () => {
  const html='<title>topic</title><link rel="canonical" href="https://underc0de.org/foro/web-security/topic/"><div id="forumposts"><div class="post_wrapper"><div class="poster"><h4><a href="https://underc0de.org/foro/index.php?action=profile;u=1">Person</a></h4></div><div class="keyinfo"><h5><a href="https://underc0de.org/foro/index.php?topic=101.msg1001#msg1001">Title</a></h5><div class="smalltext">« en: Diciembre 01, 2020, 10:00 »</div></div><div class="inner" id="msg_1001">Discussion of Underc0de IA and Generado por IA is content, not metadata.</div></div></div>';
  const parsed=parseTopic(html,'https://underc0de.org/foro/web-security/topic/',null);
  assert.equal(parsed.messages[0]?.provenance.aiStatus,'unknown'); assert.match(parsed.messages[0]!.body.text,/Generado por IA/);
});