import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { VERSION } from '../src/server.js';

test('MCP/CLI version and default User-Agent derive from the package manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, manifest.version);
  assert.equal(loadConfig({}).userAgent, `underc0de-mcp/${manifest.version} (read-only public research)`);
  assert.equal(loadConfig({ UNDERC0DE_USER_AGENT: 'operator-agent/1.2' }).userAgent, 'operator-agent/1.2');
});
