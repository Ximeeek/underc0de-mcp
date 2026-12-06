import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSessionCheckpoint, writeSessionCheckpoint, type SessionCheckpoint } from '../src/session-checkpoint.js';

const ID = 'a'.repeat(64);
const HOME = 'https://underc0de.org/foro/';
const FILE = 'session-checkpoint.json';
const execFileAsync = promisify(execFile);
function checkpoint(now = Date.now()): SessionCheckpoint {
  return { version: 1, browserId: ID, url: HOME, timeOrigin: now - 10_000.25, httpStatus: 200, httpStatusSource: 'navigation_response', cloudflareChallenge: false, lastStarted: now - 1000, cooldownUntil: now + 60_000 };
}
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-checkpoint-test-'));
  return { directory, file: path.join(directory, FILE), cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test('checkpoint roundtrip retains only allowed local timing and document metadata', async () => {
  const f = await fixture();
  try {
    const value = { ...checkpoint(), pendingChallenge: HOME + 'index.php?topic=5.0', cookie: 'private-cookie-value', html: '<p>private page</p>', endpoint: 'ws://127.0.0.1/private' };
    await writeSessionCheckpoint(f.directory, value);
    const raw = await readFile(f.file, 'utf8');
    assert.equal(raw.includes('private'), false);
    const { cookie: _cookie, html: _html, endpoint: _endpoint, ...expected } = value;
    assert.deepEqual(await readSessionCheckpoint(f.directory, ID), expected);
    assert.deepEqual(JSON.parse(raw), expected);
    assert.equal((await stat(f.file)).isFile(), true);
    if (process.platform !== 'win32') assert.equal((await stat(f.file)).mode & 0o777, 0o600);
  } finally { await f.cleanup(); }
});

test('atomic replacement publishes a complete new record and cleans temporary files', async () => {
  const f = await fixture();
  try {
    const first = checkpoint();
    await writeSessionCheckpoint(f.directory, first);
    const next = { ...first, httpStatus: 403, cloudflareChallenge: true, pendingChallenge: HOME };
    await writeSessionCheckpoint(f.directory, next);
    assert.deepEqual(await readSessionCheckpoint(f.directory, ID), next);
    assert.deepEqual(await readdir(f.directory), [FILE]);
  } finally { await f.cleanup(); }
});

test('ordinary Windows 8.3 directory aliases are not mistaken for symlinked ancestors', async () => {
  if (process.platform !== 'win32') return;
  const f = await fixture();
  try {
    const directory = path.join(f.directory, 'ordinary checkpoint metadata directory');
    await mkdir(directory);
    // cmd's short-path expansion is read-only; no paths are moved or deleted here.
    const { stdout } = await execFileAsync('cmd.exe', ['/d', '/s', '/c', `for %I in ("${directory}") do @echo %~sI`], { windowsHide: true, windowsVerbatimArguments: true });
    const alias = stdout.trim();
    assert.equal(path.isAbsolute(alias), true);
    const value = checkpoint();
    await writeSessionCheckpoint(alias, value);
    assert.deepEqual(await readSessionCheckpoint(directory, ID), value);
    assert.deepEqual(await readSessionCheckpoint(alias, ID), value);
  } finally { await f.cleanup(); }
});

test('absent checkpoints and unsafe or missing directories are optional and never created', async () => {
  const f = await fixture();
  try {
    assert.equal(await readSessionCheckpoint(f.directory, ID), undefined);
    const absent = path.join(f.directory, 'absent');
    await writeSessionCheckpoint(absent, checkpoint());
    assert.equal(await readSessionCheckpoint(absent, ID), undefined);
    await assert.rejects(stat(absent), { code: 'ENOENT' });
    for (const directory of ['', '.', path.parse(f.directory).root, f.directory + '\u0000bad']) {
      assert.equal(await readSessionCheckpoint(directory, ID), undefined);
      await writeSessionCheckpoint(directory, checkpoint());
    }
    assert.deepEqual(await readdir(f.directory), []);
  } finally { await f.cleanup(); }
});

test('another browser identity cannot inherit a checkpoint', async () => {
  const f = await fixture();
  try {
    await writeSessionCheckpoint(f.directory, checkpoint());
    assert.equal(await readSessionCheckpoint(f.directory, 'b'.repeat(64)), undefined);
    assert.equal(await readSessionCheckpoint(f.directory, 'not-an-identity'), undefined);
  } finally { await f.cleanup(); }
});

test('malformed, oversized and non-UTF8 checkpoints are ignored', async () => {
  const f = await fixture();
  try {
    for (const raw of ['{', 'null', '[]', 'true', '{}', ' '.repeat(16 * 1024 + 1), Buffer.from([0xff, 0xfe, 0xfd])]) {
      await writeFile(f.file, raw);
      assert.equal(await readSessionCheckpoint(f.directory, ID), undefined);
    }
  } finally { await f.cleanup(); }
});

test('untrusted metadata rejects malformed identity, types, status and evidence sources', async () => {
  const f = await fixture();
  const now = Date.now();
  try {
    const valid = checkpoint(now);
    const invalid: Record<string, unknown>[] = [
      { version: 2 }, { browserId: 'A'.repeat(64) }, { browserId: 123 },
      { httpStatus: -1 }, { httpStatus: 99 }, { httpStatus: 600 }, { httpStatus: 200.5 }, { httpStatus: '200' },
      { httpStatusSource: 'browser_fetch_response' }, { httpStatusSource: {} }, { httpStatusSource: 'unknown' },
      { httpStatus: 0 }, { cloudflareChallenge: 'false' }, { cloudflareChallenge: null }, { pendingChallenge: null },
    ];
    for (const patch of invalid) {
      await writeFile(f.file, JSON.stringify({ ...valid, ...patch }));
      assert.equal(await readSessionCheckpoint(f.directory, ID, now), undefined, JSON.stringify(patch));
    }
    await writeFile(f.file, JSON.stringify({ ...valid, httpStatus: 0, httpStatusSource: 'unknown' }));
    assert.equal((await readSessionCheckpoint(f.directory, ID, now))?.httpStatus, 0);
  } finally { await f.cleanup(); }
});

test('only canonical fixed-origin public read URLs persist; fragments and challenge parameters do not', async () => {
  const f = await fixture();
  try {
    for (const url of [
      '/foro/', 'https://evil.test/foro/', 'http://underc0de.org/foro/', 'https://u:p@underc0de.org/foro/',
      HOME + '#msg123', HOME + '?__cf_chl_tk=private', HOME + 'index.php?action=logout',
      HOME + 'index.php?action=search&__cf_chl_tk=private', HOME + 'index.php?action=post',
      HOME + 'index.php?topic=1.0&topic=2.0', HOME + '%2fescape/', HOME + '\u0000', HOME + 'a'.repeat(8192),
    ]) {
      for (const field of ['url', 'pendingChallenge']) {
        await writeFile(f.file, JSON.stringify({ ...checkpoint(), [field]: url }));
        assert.equal(await readSessionCheckpoint(f.directory, ID), undefined, field + ': ' + url.slice(0, 150));
      }
    }
  } finally { await f.cleanup(); }
});

test('timings have finite bounded ranges and expired cooldown becomes zero', async () => {
  const f = await fixture();
  const now = Date.now();
  try {
    for (const patch of [
      { timeOrigin: 0 }, { timeOrigin: -1 }, { timeOrigin: now + 1 }, { timeOrigin: null }, { timeOrigin: '12' },
      { lastStarted: -1 }, { lastStarted: now + 1 }, { lastStarted: now - 0.25 }, { lastStarted: null },
      { cooldownUntil: -1 }, { cooldownUntil: now + 7 * 24 * 60 * 60 * 1000 + 1 }, { cooldownUntil: now + 0.5 },
    ]) {
      await writeFile(f.file, JSON.stringify({ ...checkpoint(now), ...patch }));
      assert.equal(await readSessionCheckpoint(f.directory, ID, now), undefined, JSON.stringify(patch));
    }
    const value = { ...checkpoint(now), cooldownUntil: now - 1 };
    await writeFile(f.file, JSON.stringify(value));
    assert.deepEqual(await readSessionCheckpoint(f.directory, ID, now), { ...value, cooldownUntil: 0 });
    assert.equal(await readSessionCheckpoint(f.directory, ID, Number.NaN), undefined);
    assert.equal(await readSessionCheckpoint(f.directory, ID, Number.POSITIVE_INFINITY), undefined);
  } finally { await f.cleanup(); }
});

test('invalid writes leave existing metadata untouched and create no temporary files', async () => {
  const f = await fixture();
  try {
    const value = checkpoint();
    await writeSessionCheckpoint(f.directory, value);
    const before = await readFile(f.file, 'utf8');
    for (const patch of [{ url: HOME + '#msg1' }, { browserId: 'secret' }, { timeOrigin: Number.NaN }, { lastStarted: Number.POSITIVE_INFINITY }]) {
      await writeSessionCheckpoint(f.directory, { ...value, ...patch });
      assert.equal(await readFile(f.file, 'utf8'), before);
    }
    assert.deepEqual(await readdir(f.directory), [FILE]);
  } finally { await f.cleanup(); }
});

test('a non-file destination is never read or replaced', async () => {
  const f = await fixture();
  try {
    await mkdir(f.file);
    assert.equal(await readSessionCheckpoint(f.directory, ID), undefined);
    await writeSessionCheckpoint(f.directory, checkpoint());
    assert.equal((await stat(f.file)).isDirectory(), true);
    assert.deepEqual(await readdir(f.directory), [FILE]);
  } finally { await f.cleanup(); }
});

test('directory links are rejected without modifying their target', async t => {
  const f = await fixture();
  try {
    const target = path.join(f.directory, 'target');
    const link = path.join(f.directory, 'link');
    await mkdir(target);
    try { await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) { t.skip('Directory links unavailable in this environment'); return; } throw error; }
    await writeSessionCheckpoint(link, checkpoint());
    assert.equal(await readSessionCheckpoint(link, ID), undefined);
    assert.deepEqual(await readdir(target), []);
    const child = path.join(target, 'child');
    await mkdir(child);
    await writeSessionCheckpoint(path.join(link, 'child'), checkpoint());
    assert.equal(await readSessionCheckpoint(path.join(link, 'child'), ID), undefined);
    assert.deepEqual(await readdir(child), [], 'a linked ancestor remains unsafe even when the final directory is ordinary');
  } finally { await f.cleanup(); }
});

test('file links are ignored and are never replaced by a writer', async t => {
  const f = await fixture();
  try {
    const target = path.join(f.directory, 'target.json');
    const raw = JSON.stringify(checkpoint());
    await writeFile(target, raw);
    try { await symlink(target, f.file, 'file'); }
    catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) { t.skip('File links unavailable in this environment'); return; } throw error; }
    assert.equal(await readSessionCheckpoint(f.directory, ID), undefined);
    await writeSessionCheckpoint(f.directory, checkpoint());
    assert.equal((await lstat(f.file)).isSymbolicLink(), true);
    assert.equal(await readFile(target, 'utf8'), raw);
  } finally { await f.cleanup(); }
});
