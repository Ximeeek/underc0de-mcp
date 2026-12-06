import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserSession } from '../src/browser.js';
import { loadConfig } from '../src/config.js';
import { camoufoxRuntime } from '../src/camoufox.js';

async function fakePreparedModel(packageDirectory: string) {
  const modelDir = path.join(packageDirectory, 'node_modules', 'fpgen-js');
  await mkdir(modelDir, { recursive: true });
  await writeFile(path.join(modelDir, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(path.join(modelDir, 'index.js'), 'export {};');
  await writeFile(path.join(modelDir, 'model.js'), "import {existsSync} from 'node:fs'; export function isModelInstalled(){return existsSync(new URL('./ready',import.meta.url));}");
  await writeFile(path.join(modelDir, 'ready'), 'synthetic model stamp');
  return modelDir;
}

test('a missing optional runtime fails without launching Chromium and releases the profile lock', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-camoufox-missing-'));
  const config = loadConfig({ UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_DATA_DIR: directory });
  const session = new BrowserSession(config, { launch: () => { throw new Error('Chromium must never launch for this engine'); } });
  try {
    assert.throws(() => camoufoxRuntime(config), { code: 'BROWSER_RUNTIME_MISSING' });
    await assert.rejects(session.openSession(), { code: 'BROWSER_RUNTIME_MISSING' });
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
    await assert.rejects(stat(path.join(directory, 'chrome-profile')), { code: 'ENOENT' });
    assert.equal((await session.status()).state, 'not_started');
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('Camoufox requires a preinstalled executable, reuses its context and closes without Chromium CDP', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-camoufox-fixture-'));
  const runtimeDirectory = path.join(directory, 'runtime');
  const packageDirectory = path.join(runtimeDirectory, 'node_modules', 'camoufox');
  await mkdir(packageDirectory, { recursive: true });
  await writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  const entryPoint = path.join(packageDirectory, 'index.js');
  await writeFile(entryPoint, `
export const state = { launches: 0, closes: 0, failSetup: false, options: null, pages: [] };
export const DefaultAddons = { syntheticAddon: 'disabled' };
export async function Camoufox(options) {
  state.launches++; state.options = options;
  const makePage = () => ({ closed: false, isClosed() { return this.closed; }, url: () => 'https://underc0de.org/foro/', content: async () => '<title>Underc0de</title><div id="boardindex_table">Public boards</div>', evaluate: async () => Date.now(), setDefaultTimeout() { if (state.failSetup) throw Error('fixture setup failure'); }, on() {}, off() {}, route: async () => {}, unroute: async () => {} });
  state.pages = [makePage()];
  // Persistent contexts may have no Browser object. They must still be reused and closed.
  return { browser: () => null, pages: () => state.pages, newPage: async () => { const page = makePage(); state.pages.push(page); return page; }, close: async () => { state.closes++; } };
}
`);
  const modelDir = await fakePreparedModel(packageDirectory);
  const config = loadConfig({ UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_DATA_DIR: directory, UNDERC0DE_CAMOUFOX_RUNTIME_DIR: runtimeDirectory });
  const session = new BrowserSession(config);
  const runtime = await import(pathToFileURL(entryPoint).href);
  try {
    await assert.rejects(session.openSession(), { code: 'BROWSER_EXECUTABLE_MISSING' });
    assert.equal(runtime.state.launches, 0, 'a missing binary must not trigger an automatic download on MCP stdout');
    config.camoufoxExecutable = path.join(directory, 'fixture-browser.exe');
    await writeFile(config.camoufoxExecutable, 'fixture');
    await rm(path.join(modelDir, 'ready'));
    await assert.rejects(session.openSession(), { code: 'BROWSER_MODEL_MISSING' });
    assert.equal(runtime.state.launches, 0, 'an unprepared model fails before the runtime can start a download');
    await writeFile(path.join(modelDir, 'ready'), 'synthetic ready');
    const status = await session.openSession();
    assert.equal(status.state, 'ready');
    assert.equal(status.browserEngine, 'camoufox');
    assert.equal(status.keepBrowserAlive, false);
    await session.openSession();
    assert.equal(runtime.state.launches, 1);
    runtime.state.pages[0].closed = true;
    assert.equal((await session.openSession()).state, 'ready');
    assert.equal(runtime.state.launches, 1, 'a closed tab must not leak and replace its existing Camoufox context');
    assert.equal(runtime.state.pages.length, 2);
    assert.equal(runtime.state.closes, 0);
    assert.equal(runtime.state.options.humanize, false);
    assert.deepEqual(runtime.state.options.exclude_addons, ['syntheticAddon']);
    assert.deepEqual(runtime.state.options.addons, []);
    assert.equal(runtime.state.options.geoip, false);
    assert.equal(runtime.state.options.persistent_context, true);
    assert.equal(runtime.state.options.user_data_dir, path.join(directory, 'camoufox-profile'));
    assert.deepEqual(await session.closeSession(), { closed: true, detached: true, profileRetained: true });
    assert.equal(runtime.state.closes, 1);
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
    runtime.state.failSetup = true;
    await assert.rejects(session.openSession(), { code: 'BROWSER_START_FAILED' });
    assert.equal(runtime.state.closes, 2, 'failed setup closes the already launched context');
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('normal MCP disconnect closes Camoufox while retaining its dedicated profile', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'underc0de-camoufox-disconnect-'));
  const packageDirectory = path.join(directory, 'runtime', 'node_modules', 'camoufox');
  await mkdir(packageDirectory, { recursive: true });
  await writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  const entryPoint = path.join(packageDirectory, 'index.js');
  await writeFile(entryPoint, `
export const state = { closes: 0 };
export const DefaultAddons = { syntheticAddon: 'disabled' };
export async function Camoufox() {
  const page = { isClosed: () => false, url: () => 'https://underc0de.org/foro/', content: async () => '<title>Underc0de</title>', evaluate: async () => Date.now(), setDefaultTimeout() {}, on() {}, off() {}, route: async () => {}, unroute: async () => {} };
  return { browser: () => null, pages: () => [page], close: async () => { state.closes++; } };
}`);
  await fakePreparedModel(packageDirectory);
  const executable = path.join(directory, 'fixture-browser.exe');
  await writeFile(executable, 'fixture');
  const runtime = await import(pathToFileURL(entryPoint).href);
  const session = new BrowserSession(loadConfig({ UNDERC0DE_BROWSER_ENGINE: 'camoufox', UNDERC0DE_DATA_DIR: directory, UNDERC0DE_CAMOUFOX_RUNTIME_DIR: path.join(directory, 'runtime'), UNDERC0DE_CAMOUFOX_EXECUTABLE: executable }));
  try {
    await session.openSession();
    await session.close();
    assert.equal(runtime.state.closes, 1);
    assert.equal((await stat(path.join(directory, 'camoufox-profile'))).isDirectory(), true);
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});
