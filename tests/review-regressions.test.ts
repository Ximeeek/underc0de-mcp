import assert from 'node:assert/strict';
import test from 'node:test';
import { browserNavigationAllowed, safeDocumentUrl } from '../src/browser.js';
import { topicPath } from '../src/urls.js';
import { parseTopic } from '../src/parser.js';

test('normal site verification parameters are allowed internally but never become citations', () => {
  const challenged = 'https://underc0de.org/foro/?__cf_chl_tk=private-ephemeral-token';
  assert.equal(browserNavigationAllowed(challenged), true);
  assert.equal(safeDocumentUrl(challenged), 'https://underc0de.org/foro/');
  const native = 'https://underc0de.org/foro/index.php?topic=7.0;__cf_chl_rt_tk=private';
  assert.equal(browserNavigationAllowed(native), true);
  assert.equal(safeDocumentUrl(native), 'https://underc0de.org/foro/index.php?topic=7.0');
  assert.equal(browserNavigationAllowed('https://underc0de.org/foro/index.php?action=logout;__cf_chl_tk=private'), false);
  assert.equal(browserNavigationAllowed('https://evil.test/foro/?__cf_chl_tk=private'), false);
  assert.equal(browserNavigationAllowed(challenged, 'POST'), false);
});

test('a message-only URL remains an exact citation when its topic ID is unknown', () => {
  const url = 'https://underc0de.org/foro/index.php?msg=11';
  assert.equal(topicPath(url, 0, null), '/foro/index.php?msg=11');
  const parsed = parseTopic('<title>Synthetic topic</title><div id="forumposts"><div class="windowbg"><div class="poster"><h4>Example author</h4></div><div class="postarea"><div class="keyinfo"><h5><a href="' + url + '#msg11">Synthetic subject</a></h5><div class="smalltext">en: 6 Diciembre 2026, 10:00</div></div><div id="msg_11" class="post">Synthetic message</div></div></div></div>', url, null);
  assert.equal(parsed.id, null);
  assert.equal(parsed.url, url);
  assert.equal(parsed.messages[0]?.id, 11);
  assert.throws(() => topicPath(url, 20), { code: 'INVALID_ARGUMENT' });
});
