import test from 'node:test';
import assert from 'node:assert/strict';
import { boardPath, boardReference, encodeSearch, id, offset, publicLink, searchPath, topicIdFromLink, topicPath, topicReference } from '../src/urls.js';

// These are synthetic URL-contract tests, not evidence that upstream routes are currently accessible.
const home = 'https://underc0de.org/foro/';
test('numeric IDs and offsets remain bounded before any network operation', () => {
  assert.equal(id('0007'), 7); assert.equal(offset(0), 0); assert.equal(offset(1_000_000), 1_000_000);
  for (const value of [0, -1, 1.5, NaN, Infinity, '7.0', '1;action=delete', 2_147_483_648]) assert.throws(() => id(value));
  for (const value of [-1, 0.5, NaN, 1_000_001]) assert.throws(() => offset(value));
});
test('native numeric references use the /foro/ prefix and preserve exact targets', () => {
  assert.deepEqual(topicReference('101'), { id: 101, offset: 0, messageId: null, path: '/foro/index.php?topic=101.0' });
  assert.deepEqual(boardReference(7), { id: 7, offset: 0, path: '/foro/index.php?board=7.0' });
  assert.equal(topicPath(101, 20), '/foro/index.php?topic=101.20');
  assert.equal(topicPath(101, 0, 1001), '/foro/index.php?topic=101.msg1001');
  assert.equal(boardPath(7, 40), '/foro/index.php?board=7.40');
  assert.deepEqual(topicReference(home + 'index.php?topic=101.msg1001#msg1001'), { id: 101, offset: 0, messageId: 1001, path: '/foro/index.php?topic=101.msg1001' });
  assert.deepEqual(topicReference(home + 'index.php?msg=1001'), { id: null, offset: 0, messageId: 1001, path: '/foro/index.php?msg=1001' });
});
test('friendly topic and board slugs stay opaque instead of inventing native IDs', () => {
  assert.deepEqual(topicReference(home + 'web-security/synthetic-25422-topic/20/'), { id: null, offset: 20, messageId: null, path: '/foro/web-security/synthetic-25422-topic/20/' });
  assert.deepEqual(topicReference(home + 'web-security/synthetic-topic/msg1001/'), { id: null, offset: 0, messageId: 1001, path: '/foro/web-security/synthetic-topic/msg1001/' });
  assert.deepEqual(boardReference(home + 'web-security/40/'), { id: null, offset: 40, path: '/foro/web-security/40/' });
  assert.equal(topicPath(home + 'web-security/topic123/', 20), '/foro/web-security/topic123/20/');
  assert.equal(topicPath(home + 'web-security/topic123/msg1001/', 0, null), '/foro/web-security/topic123/');
  assert.equal(boardPath(home + 'board123/', 20), '/foro/board123/20/');
  assert.equal(topicIdFromLink(home + 'en/25422-synthetic-topic/'), null);
});
test('message fragments are validated and disagreeing exact targets fail closed', () => {
  assert.equal(topicReference(home + 'web-security/topic/#msg1001').messageId, 1001);
  assert.throws(() => topicReference(home + 'web-security/topic/msg1001/#msg1002'), { code: 'INVALID_URL' });
  assert.throws(() => topicReference(home + 'index.php?topic=101.msg1001#msg1002'), { code: 'INVALID_URL' });
  assert.throws(() => topicPath(home + 'index.php?msg=1001', 20), { code: 'INVALID_ARGUMENT' });
});
test('off-origin, action, session, duplicate and encoded-delimiter inputs are rejected', () => {
  const bad = [
    'https://evil.test/foro/board/topic/', 'https://underc0de.org.evil.test/foro/board/topic/',
    'https://user:secret@underc0de.org/foro/board/topic/', 'https://underc0de.org:444/foro/board/topic/',
    'file:///foro/board/topic/', 'javascript:alert(1)', 'https://underc0de.org/other/board/topic/',
    home + 'index.php?topic=101.0;action=remove', home + 'index.php?topic=101.0;PHPSESSID=secret',
    home + 'index.php?topic=101.0&topic=102.0', home + 'board/topic/?action=delete',
    home + 'board/topic/#new', home + 'board/topic%2fdelete/', home + 'board/%6Cogout/',
    home + 'board/topic%0a/', home + 'board/topic%zz/', home + 'board/topic', home + 'board//topic/',
  ];
  for (const value of bad) assert.throws(() => topicReference(value), value);
  for (const value of [home + 'index.php?board=7.0;action=login', home + 'logout/', home + 'login/', home + 'tema/', home + 'en/']) assert.throws(() => boardReference(value), value);
});
test('references remain inert HTTP URLs and unsafe schemes/credentials are dropped', () => {
  assert.equal(publicLink('index.php?topic=101.0'), home + 'index.php?topic=101.0');
  assert.equal(publicLink('https://owasp.org/test'), 'https://owasp.org/test');
  for (const value of ['javascript:alert(1)', 'data:text/html,hello', 'ftp://example.com/file', 'https://user:secret@example.com/', 'https://example.com/\nsecret']) assert.equal(publicLink(value), null);
  assert.equal(publicLink('x'.repeat(4097)), null);
});
test('own-forum session and challenge parameters never escape in reference URLs', () => {
  const result=publicLink(home+'index.php?topic=101.msg1001;PHPSESSID=private;sesc=private;sc=private;sid=private;__cf_chl_tk=private;cf_chl_token=private#msg1001');
  assert.equal(result,home+'index.php?topic=101.msg1001#msg1001');
  assert.equal(publicLink(home+'index.php?board=7.0;sid=private'),home+'index.php?board=7.0');
  assert.equal(publicLink(home+'web-security/topic/;PHPSESSID=private/'),null);
  assert.equal(publicLink(home+'web-security/topic/%3Bsid=private/'),null);
  assert.equal(publicLink('https://example.test/reference?sid=ordinary-external-data'),'https://example.test/reference?sid=ordinary-external-data');
});
test('query encoding uses standard UTF-8 and never inherits another forum legacy encoding', () => {
  assert.equal(encodeSearch('programación'), 'programaci%C3%B3n');
  assert.equal(encodeSearch('programacio\u0301n'), 'programaci%C3%B3n');
  assert.equal(encodeSearch('łódź 東京'), '%C5%82%C3%B3d%C5%BA%20%E6%9D%B1%E4%BA%AC');
  assert.equal(encodeSearch('abc;action=delete&x=%'), 'abc%3Baction%3Ddelete%26x%3D%25');
  assert.throws(() => encodeSearch('abc\u0000def'), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => encodeSearch('\ud800'), { code: 'INVALID_ARGUMENT' });
});
test('search filter construction is bounded and deduplicates board IDs', () => {
  const path = searchPath({ query: 'programación xss', boardIds: [7, 7, 8], start: 20, titleOnly: true, match: 'any', sort: 'newest', minAgeDays: 2, maxAgeDays: 365, author: 'José' });
  assert.match(path, /^\/foro\/index\.php\?action=search2;/);
  assert.match(path, /search=programaci%C3%B3n%20xss/); assert.match(path, /userspec=Jos%C3%A9/);
  assert.match(path, /sort=id_msg%7Cdesc/); assert.match(path, /subject_only=1/);
  assert.equal((path.match(/brd\[7\]=7/g) ?? []).length, 1);
  assert.match(searchPath({query:'x'.repeat(100),sort:'oldest'}), /sort=id_msg%7Casc/);
  assert.match(searchPath({query:'xss',sort:'most_replies'}), /sort=num_replies%7Cdesc/);
  for (const options of [{query:'xx'},{query:'x'.repeat(101)},{query:'xss',start:-1},{query:'xss',minAgeDays:100,maxAgeDays:1},{query:'xss',boardIds:[0]},{query:'xss',author:' '}]) assert.throws(() => searchPath(options));
});
