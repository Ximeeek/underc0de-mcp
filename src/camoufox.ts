import { checkCancelled, interruptible } from './cancellation.js';
import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserContext } from 'playwright-core';
import type { Config } from './config.js';
import { ForumError } from './errors.js';

/** The optional engine and its Playwright peer live in an explicitly installed runtime. */
export function camoufoxRuntime(config: Pick<Config, 'camoufoxRuntimeDir'>): { entryPoint: string } {
  try {
    const requireRuntime = createRequire(path.join(config.camoufoxRuntimeDir, 'package.json'));
    return { entryPoint: requireRuntime.resolve('camoufox') };
  } catch {
    throw new ForumError('BROWSER_RUNTIME_MISSING', 'Install the separate Camoufox runtime described in README.md before selecting this engine.');
  }
}

/** Fail before the launcher's first-use model download can run inside MCP. */
async function requirePreparedModel(entryPoint: string): Promise<void> {
  try {
    const requireRuntime = createRequire(entryPoint);
    const fpgenEntry = requireRuntime.resolve('fpgen-js');
    const model = await import(new URL('./model.js', pathToFileURL(fpgenEntry)).href);
    if (typeof model.isModelInstalled !== 'function') throw new Error('unsupported runtime model interface');
    if (!model.isModelInstalled()) throw new ForumError('BROWSER_MODEL_MISSING', 'Prepare the optional Camoufox model with its fetch command outside MCP, then retry. Runtime downloads are not started by this server.');
  } catch (error) {
    if (error instanceof ForumError) throw error;
    throw new ForumError('BROWSER_RUNTIME_INVALID', 'The optional runtime lacks the supported model preflight. Install the pinned runtime versions documented in README.md.');
  }
}

/** Explicitly prepared binary/model; no cookies export or personal-profile transfer. */
export async function launchCamoufox(config: Config, signal?: AbortSignal): Promise<BrowserContext> {
  checkCancelled(signal);
  const { entryPoint } = camoufoxRuntime(config);
  if (!config.camoufoxExecutable || !(await stat(config.camoufoxExecutable).catch(() => undefined))?.isFile()) {
    throw new ForumError('BROWSER_EXECUTABLE_MISSING', 'Install the optional Camoufox browser outside MCP and set UNDERC0DE_CAMOUFOX_EXECUTABLE to its executable.');
  }
  const runtime = await import(pathToFileURL(entryPoint).href);
  if (typeof runtime.Camoufox !== 'function') throw new ForumError('BROWSER_RUNTIME_INVALID', 'The selected runtime does not export the Camoufox launcher.');
  await requirePreparedModel(entryPoint);
  if (!runtime.DefaultAddons || typeof runtime.DefaultAddons !== 'object') throw new ForumError('BROWSER_RUNTIME_INVALID', 'The optional runtime does not expose its documented addon configuration.');
  checkCancelled(signal);
  const context: unknown = await interruptible(Promise.resolve(runtime.Camoufox({
    executable_path: config.camoufoxExecutable,
    persistent_context: true,
    user_data_dir: path.join(config.dataDir, 'camoufox-profile'),
    headless: config.headless,
    enable_cache: true,
    humanize: false,
    geoip: false,
    addons: [],
    exclude_addons: Object.keys(runtime.DefaultAddons),
    timeout: config.browserStartTimeoutMs,
  })).then(async (context: unknown) => {
    if (signal?.aborted) { if (context && typeof (context as BrowserContext).close === 'function') await (context as BrowserContext).close().catch(() => {}); checkCancelled(signal); }
    return context;
  }), signal);
  if (!context || typeof (context as BrowserContext).pages !== 'function' || typeof (context as BrowserContext).close !== 'function') {
    // An invalid runtime may still have returned a closable context.
    if (context && typeof (context as BrowserContext).close === 'function') await (context as BrowserContext).close().catch(() => {});
    throw new ForumError('BROWSER_RUNTIME_INVALID', 'Camoufox did not return a persistent browser context.');
  }
  return context as BrowserContext;
}
