import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyWindow, ForumClient } from '../src/forum.js';
import { parseBody, type Body } from '../src/parser.js';
import { truncateUnicode } from '../src/unicode.js';
import { toolResult } from '../src/server.js';
import { planResearch } from '../src/research.js';

const base = 'https://underc0de.org/foro/index.php?topic=1.0';
const body = (text = ''): Body => ({ text, codeBlocks: [], quotes: [], links: [], media: [], extractionTruncated: false });
const stream = (result: ReturnType<typeof bodyWindow>) => result.text + result.codeBlocks.map(block => block.text).join('') + result.quotes.map(quote => quote.text).join('');
const wellFormed = (text: string) => assert.equal(Buffer.from(text).toString('utf8'), text, 'no independently returned text may contain lone surrogates');
const topic = (contents: string[]) => '<title>Unicode fixture</title><div id="forumposts">' + contents.map((content, index) => '<div class="post_wrapper"><div class="postarea"><div class="keyinfo"><h5><a href="https://underc0de.org/foro/index.php?topic=1.msg' + (index + 11) + '#msg' + (index + 11) + '">Unicode fixture</a></h5></div><div class="inner" id="msg_' + (index + 11) + '">' + content + '</div></div></div>').join('') + '</div>';
const client = (html: string) => new ForumClient({ get: async () => ({ html, sourceUrl: base, fetchedAt: '2026-12-06T00:00:00Z', cacheHit: false, encoding: 'utf-8' }), status: () => ({}) });

test('UTF-16 prefixes never split an astral character at any limit', () => {
  const text = '😀x𐀀é👩‍💻Z';
  for (let limit = 0; limit <= text.length + 1; limit++) {
    const prefix = truncateUnicode(text, limit);
    wellFormed(prefix);
    assert.equal(text.startsWith(prefix), true);
    assert.ok(prefix.length <= limit);
    assert.ok(prefix.length >= Math.min(limit, text.length) - 1);
  }
});

test('native text/code/quote windows preserve scalar boundaries and reconstruct source exactly', () => {
  const original = body('x'.repeat(99) + '😀Z');
  original.codeBlocks = [{ language: null, quoted: false, text: 'c'.repeat(99) + '😀code' }];
  original.quotes = [{ attribution: 'a'.repeat(159) + '😀author', text: 'q'.repeat(99) + '😀quote' }];
  const expected = original.text + original.codeBlocks[0]!.text + original.quotes[0]!.text;
  let offset = 0, recovered = '';
  do {
    const result = bodyWindow(original, 100, offset);
    for (const text of [result.text, ...result.codeBlocks.map(block => block.text), ...result.quotes.flatMap(quote => [quote.text, quote.attribution])]) wellFormed(text);
    const text = stream(result);
    assert.equal(result.coverage.returnedContentCharacters, text.length);
    recovered += text;
    const next = result.coverage.nextContentOffset;
    if (next === null) break;
    assert.ok(next > offset);
    assert.equal(next, offset + text.length);
    offset = next;
  } while (true);
  assert.equal(recovered, expected);
  assert.equal(bodyWindow(original, 100).coverage.nextContentOffset, 99);
  for (const start of [100, original.text.length + 100, original.text.length + original.codeBlocks[0]!.text.length + 100]) {
    assert.throws(() => bodyWindow(original, 100, start), { code: 'INVALID_ARGUMENT' });
  }
  const eof = bodyWindow(original, 100, expected.length);
  assert.equal(stream(eof), ''); assert.equal(eof.coverage.nextContentOffset, null);
});

test('a one-unit aggregate remainder returns no half-character and preserves its continuation', () => {
  const result = bodyWindow(body('😀Z'), 1);
  assert.equal(result.text, ''); assert.equal(result.coverage.returnedContentCharacters, 0);
  assert.equal(result.coverage.nextContentOffset, 0);
  assert.equal(bodyWindow(body('😀Z'), 100, result.coverage.nextContentOffset!).text, '😀Z');
  assert.equal(bodyWindow(body('😀'), 2).coverage.nextContentOffset, null);
});

test('parser link/media labels and quote attribution truncate at source boundaries', () => {
  const parsed = parseBody('<a href="https://example.test/">' + 'a'.repeat(299) + '😀Z</a><img src="https://example.test/image.png" alt="' + 'a'.repeat(299) + '😀Z">', base);
  for (const label of [parsed.links[0]!.text, parsed.media[0]!.alt]) { wellFormed(label); assert.equal(label.length, 299); }
  const original = body();
  original.quotes = [{ attribution: 'a'.repeat(159) + '😀Z', text: 'quote' }];
  const quote = bodyWindow(original, 100).quotes[0]!;
  assert.equal(quote.attribution.length, 159); assert.equal(quote.attributionTruncated, true);
});

test('native client read_post and MCP result preserve Unicode and reject split offsets', async () => {
  const forum = client(topic(['x'.repeat(99) + '😀Z']));
  const first = await forum.readPost({ topic: 1, maxContentChars: 100 });
  assert.equal(first.message.body.text, 'x'.repeat(99));
  const next = await forum.readPost({ topic: 1, maxContentChars: 100, contentOffset: first.message.body.coverage.nextContentOffset! });
  assert.equal(first.message.body.text + next.message.body.text, 'x'.repeat(99) + '😀Z');
  await assert.rejects(forum.readPost({ topic: 1, contentOffset: 100 }), { code: 'INVALID_ARGUMENT' });
  const serialized = await toolResult(() => first);
  assert.equal(JSON.stringify(serialized).includes('\\ud83d'), false);
  assert.equal((JSON.parse(serialized.content[0]!.text).data.message.body.text), first.message.body.text);
});

test('native aggregate topic and code reference budgets count the returned safe prefixes', async () => {
  const forum = client(topic(['x'.repeat(50_000), 'x'.repeat(9999), '😀Z']));
  const result = await forum.readTopic({ topic: 1, maxContentChars: 50_000 });
  assert.equal(result.messages[2]!.body.text, '');
  assert.equal(result.messages[2]!.body.coverage.nextContentOffset, 0);
  assert.equal(result.messages.reduce((sum, message) => sum + message.body.coverage.returnedContentCharacters, 0), 59_999);
  const references = await client(topic(['<pre>' + 'x'.repeat(99) + '😀Z</pre>'])).extractReferences({ topic: 1, maxCodeChars: 100 });
  const code = references.items.find(item => item.type === 'code')!;
  assert.equal(code.text, 'x'.repeat(99)); assert.equal(code.truncated, true);
  const blocks = ['x'.repeat(9999), ...Array.from({ length: 4 }, () => 'x'.repeat(10_000)), '😀Z'];
  const aggregate = await client(topic([blocks.map(text => '<pre>' + text + '</pre>').join('')])).extractReferences({ topic: 1, maxCodeChars: 10_000 });
  assert.equal(aggregate.items.at(-1)?.text, ''); assert.equal(aggregate.items.at(-1)?.truncated, true);
  assert.equal(aggregate.items.reduce((sum, item) => sum + (item.text?.length ?? 0), 0), 49_999);
});

test('native search snippets and RSS item/aggregate windows preserve complete characters', async () => {
  const text = 'x'.repeat(99) + '😀Z';
  const search = '<form action="https://underc0de.org/foro/index.php?action=search2"><input name="search"></form><div id="search_results"><div class="windowbg core_posts"><div class="topic_details"><h5><a href="https://underc0de.org/foro/index.php?topic=1.msg11#msg11">Result</a></h5></div><div class="list_posts">' + text + '</div></div></div>';
  const result = await client(search).search({ query: 'xss', maxSnippetChars: 100 });
  assert.equal(result.results[0]!.snippet, 'x'.repeat(99)); assert.equal(result.results[0]!.snippetTruncated, true);
  const rss = (contents: string[]) => '<rss version="2.0"><channel>' + contents.map(content => '<item><title>RSS</title><link>https://underc0de.org/foro/index.php?topic=1.msg11#msg11</link><description><![CDATA[<p>' + content + '</p>]]></description></item>').join('') + '</channel></rss>';
  const recent = await client(rss([text])).recentPosts({ maxContentChars: 100 });
  assert.equal(recent.items[0]!.body.text, 'x'.repeat(99));
  const aggregate = await client(rss(['x'.repeat(9999), ...Array.from({ length: 3 }, () => 'x'.repeat(10_000)), '😀Z'])).recentPosts({ maxContentChars: 10_000 });
  assert.equal(aggregate.items.at(-1)!.body.text, ''); assert.equal(aggregate.items.at(-1)!.body.coverage.nextContentOffset, 0);
  assert.equal(aggregate.items.reduce((sum, item) => sum + item.body.coverage.returnedContentCharacters, 0), 39_999);
});

test('curated input query truncation keeps valid astral source characters', () => {
  const result = planResearch('x'.repeat(159) + '😀Z');
  const query = result.queries.find(query => query.language === 'input')!;
  assert.equal(query.query, 'x'.repeat(159)); wellFormed(query.query);
});
