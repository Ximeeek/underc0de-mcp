import assert from 'node:assert/strict';
import test from 'node:test';
import { readAuthStatus } from '../src/auth.js';
import { ForumError } from '../src/errors.js';

test('auth polling retries when a challenge document is navigating', async () => {
  const state = await readAuthStatus(async () => { throw new ForumError('NAVIGATION_IN_PROGRESS', 'document is navigating'); });
  assert.equal(state, null);
});

test('auth polling preserves readable session status', async () => {
  const expected = { state: 'challenge' };
  assert.equal(await readAuthStatus(async () => expected), expected);
});

test('auth polling does not hide unrelated session failures', async () => {
  const error = new ForumError('BROWSER_NOT_ATTACHABLE', 'browser unavailable');
  await assert.rejects(readAuthStatus(async () => { throw error; }), caught => caught === error);
});
