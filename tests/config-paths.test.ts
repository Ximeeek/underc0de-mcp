import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { ForumError } from '../src/errors.js';

function invalidDataDir(value: string): void {
  assert.throws(() => loadConfig({ UNDERC0DE_DATA_DIR: value }), (error: unknown) =>
    error instanceof ForumError && error.code === 'INVALID_CONFIG' && error.details?.setting === 'UNDERC0DE_DATA_DIR');
}

test('data directory rejects canonical filesystem roots without touching disk', () => {
  const root = path.parse(process.cwd()).root;
  for (const value of [root, path.join(root, '.'), path.join(root, 'not-created', '..')]) invalidDataDir(value);
});

test('Windows root spellings cannot bypass the dedicated-directory boundary', { skip: process.platform !== 'win32' }, () => {
  for (const value of [
    'C:\\', 'C:/', 'c:/', 'C:/./', 'C:/not-created/..', 'C:\\not-created\\..',
    'C:\\\\', '\\', '/', '//audit-server/share', '\\\\audit-server\\share\\',
    '\\\\audit-server\\share\\not-created\\..', '//audit-server/share/not-created/..',
    '\\\\?\\C:\\', '\\\\?\\C:\\not-created\\..',
  ]) invalidDataDir(value);
});

test('dedicated paths and their derived state use the same normalized directory', () => {
  const root = path.parse(process.cwd()).root;
  const input = path.join(root, 'not-created', 'staging', '..', 'dedicated-state');
  const config = loadConfig({ UNDERC0DE_DATA_DIR: input });
  assert.equal(config.dataDir, path.resolve(input));
  assert.equal(config.camoufoxRuntimeDir, path.join(config.dataDir, 'camoufox-runtime'));
  if (process.platform === 'win32') {
    const share = loadConfig({ UNDERC0DE_DATA_DIR: '//audit-server/share/dedicated-state' });
    assert.equal(share.dataDir, '\\\\audit-server\\share\\dedicated-state');
  }
});

test('canonicalization does not admit relative paths or writes within an attached profile', () => {
  for (const value of ['relative/state', 'C:relative', path.join(path.parse(process.cwd()).root, 'invalid\u0000state')]) invalidDataDir(value);
  const profile = path.join(path.parse(process.cwd()).root, 'audit-attached-profile');
  const nested = path.join(profile, 'temporary', '..', 'state');
  assert.throws(() => loadConfig({ UNDERC0DE_ATTACH_PROFILE_DIR: profile, UNDERC0DE_DATA_DIR: nested }),
    (error: unknown) => error instanceof ForumError && error.code === 'INVALID_CONFIG');
  const sibling = path.join(profile, '..', 'dedicated-state');
  assert.equal(loadConfig({ UNDERC0DE_ATTACH_PROFILE_DIR: profile, UNDERC0DE_DATA_DIR: sibling }).dataDir, path.resolve(sibling));
});
