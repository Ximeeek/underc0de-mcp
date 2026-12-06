import { existsSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { ForumError } from './errors.js';
import { VERSION } from './version.js';

export type Config = {
  requestIntervalMs: number;
  timeoutMs: number;
  cacheTtlMs: number;
  maxRetries: number;
  maxResponseBytes: number;
  maxCacheEntries: number;
  userAgent: string;
  transport: 'auto' | 'http' | 'browser' | 'solver';
  htmlSolverUrl?: string;
  htmlSolverTimeoutMs: number;
  browserEngine: 'chromium' | 'camoufox';
  camoufoxRuntimeDir: string;
  camoufoxExecutable?: string;
  dataDir: string;
  chromePath?: string;
  attachProfileDir?: string;
  cdpEndpoint?: string;
  browserFetch: boolean;
  headless: boolean;
  keepBrowserAlive: boolean;
  browserStartTimeoutMs: number;
  challengeWaitMs: number;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  function integer(name: string, fallback: number, min: number, max: number): number {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (!/^\d+$/.test(raw)) throw new ForumError('INVALID_CONFIG', name + ' must be an integer.', { setting: name, min, max });
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new ForumError('INVALID_CONFIG', name + ' is outside the supported range.', { setting: name, min, max });
    return value;
  }
  function boolean(name: string, fallback: boolean): boolean {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    throw new ForumError('INVALID_CONFIG', name + ' must be true or false.', { setting: name });
  }
  const transport = env.UNDERC0DE_TRANSPORT?.trim() || 'auto';
  if (!['auto', 'http', 'browser', 'solver'].includes(transport)) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_TRANSPORT must be auto, http, browser or solver.', { setting: 'UNDERC0DE_TRANSPORT' });
  const htmlSolverUrl = env.UNDERC0DE_HTML_SOLVER_URL?.trim() || undefined;
  if (htmlSolverUrl) validateHtmlSolverUrl(htmlSolverUrl);
  if (transport === 'solver' && !htmlSolverUrl) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_TRANSPORT=solver requires UNDERC0DE_HTML_SOLVER_URL.', { setting: 'UNDERC0DE_HTML_SOLVER_URL' });
  const dataDirInput = env.UNDERC0DE_DATA_DIR?.trim() || path.join(homedir(), '.underc0de-mcp');
  if (!path.isAbsolute(dataDirInput) || /[\x00-\x1f\x7f]/.test(dataDirInput)) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_DATA_DIR must be an absolute local path without control characters.', { setting: 'UNDERC0DE_DATA_DIR' });
  // Compare and reuse one canonical spelling, including Windows slash/dot variants.
  const dataDir = path.resolve(dataDirInput);
  const chromePath = env.UNDERC0DE_CHROME_PATH?.trim() || undefined;
  const attachProfileDir = env.UNDERC0DE_ATTACH_PROFILE_DIR?.trim() || undefined;
  const cdpEndpoint = env.UNDERC0DE_CDP_ENDPOINT?.trim() || undefined;
  if (cdpEndpoint) validateCdpEndpoint(cdpEndpoint);
  if (attachProfileDir && cdpEndpoint) throw new ForumError('INVALID_CONFIG', 'Use either UNDERC0DE_ATTACH_PROFILE_DIR or UNDERC0DE_CDP_ENDPOINT, never both.', { setting: 'UNDERC0DE_CDP_ENDPOINT' });
  const browserEngine = env.UNDERC0DE_BROWSER_ENGINE?.trim() || 'chromium';
  if (!['chromium', 'camoufox'].includes(browserEngine)) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_BROWSER_ENGINE must be chromium or camoufox.', { setting: 'UNDERC0DE_BROWSER_ENGINE' });
  const camoufoxRuntimeDir = env.UNDERC0DE_CAMOUFOX_RUNTIME_DIR?.trim() || path.join(dataDir, 'camoufox-runtime');
  const camoufoxExecutable = env.UNDERC0DE_CAMOUFOX_EXECUTABLE?.trim() || undefined;
  const keepBrowserAlive = boolean('UNDERC0DE_KEEP_BROWSER_ALIVE', browserEngine === 'chromium');
  if (browserEngine === 'camoufox' && keepBrowserAlive) throw new ForumError('INVALID_CONFIG', 'Camoufox retains its dedicated profile but closes when MCP disconnects. Set UNDERC0DE_KEEP_BROWSER_ALIVE=false.', { setting: 'UNDERC0DE_KEEP_BROWSER_ALIVE' });
  if (browserEngine === 'camoufox' && (attachProfileDir || cdpEndpoint)) throw new ForumError('INVALID_CONFIG', 'Camoufox uses its own Firefox profile. Unset Chromium attachment options.', { setting: attachProfileDir ? 'UNDERC0DE_ATTACH_PROFILE_DIR' : 'UNDERC0DE_CDP_ENDPOINT' });
  for (const [setting, value] of [['UNDERC0DE_DATA_DIR', dataDir], ['UNDERC0DE_CHROME_PATH', chromePath], ['UNDERC0DE_ATTACH_PROFILE_DIR', attachProfileDir], ['UNDERC0DE_CAMOUFOX_RUNTIME_DIR', camoufoxRuntimeDir], ['UNDERC0DE_CAMOUFOX_EXECUTABLE', camoufoxExecutable]] as const) {
    if (value && (!path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value))) throw new ForumError('INVALID_CONFIG', setting + ' must be an absolute local path without control characters.', { setting });
  }
  if (attachProfileDir) {
    const relative = path.relative(path.resolve(attachProfileDir), path.resolve(dataDir));
    if (!relative || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_DATA_DIR must be outside the explicitly attached personal profile so MCP cannot write its lock into that profile.', { setting: 'UNDERC0DE_DATA_DIR' });
  }
  if (path.parse(dataDir).root === dataDir) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_DATA_DIR must be a dedicated directory, not a filesystem root.', { setting: 'UNDERC0DE_DATA_DIR' });
  const userAgent = env.UNDERC0DE_USER_AGENT?.trim() || `underc0de-mcp/${VERSION} (read-only public research)`;
  if (userAgent.length > 256 || /[\x00-\x1f\x7f]/.test(userAgent)) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_USER_AGENT must be at most 256 characters without control characters.', { setting: 'UNDERC0DE_USER_AGENT' });
  return {
    requestIntervalMs: integer('UNDERC0DE_REQUEST_INTERVAL_MS', 1500, 500, 60_000),
    timeoutMs: integer('UNDERC0DE_TIMEOUT_MS', 20_000, 1000, 120_000),
    cacheTtlMs: integer('UNDERC0DE_CACHE_TTL_MS', 30_000, 0, 300_000),
    maxRetries: integer('UNDERC0DE_MAX_RETRIES', 1, 0, 3),
    maxResponseBytes: integer('UNDERC0DE_MAX_RESPONSE_BYTES', 4 * 1024 * 1024, 65_536, 16 * 1024 * 1024),
    maxCacheEntries: integer('UNDERC0DE_MAX_CACHE_ENTRIES', 100, 0, 500),
    userAgent,
    transport: transport as Config['transport'],
    ...(htmlSolverUrl ? { htmlSolverUrl: validateHtmlSolverUrl(htmlSolverUrl) } : {}),
    htmlSolverTimeoutMs: integer('UNDERC0DE_HTML_SOLVER_TIMEOUT_MS', 60_000, 1000, 120_000),
    browserEngine: browserEngine as Config['browserEngine'],
    camoufoxRuntimeDir: path.resolve(camoufoxRuntimeDir),
    ...(camoufoxExecutable ? { camoufoxExecutable } : {}),
    dataDir,
    ...(chromePath ? { chromePath } : {}),
    ...(attachProfileDir ? { attachProfileDir: path.resolve(attachProfileDir) } : {}),
    ...(cdpEndpoint ? { cdpEndpoint } : {}),
    browserFetch: boolean('UNDERC0DE_BROWSER_FETCH', true),
    headless: boolean('UNDERC0DE_HEADLESS', true),
    keepBrowserAlive,
    browserStartTimeoutMs: integer('UNDERC0DE_BROWSER_START_TIMEOUT_MS', 20_000, 1000, 120_000),
    challengeWaitMs: integer('UNDERC0DE_CHALLENGE_WAIT_MS', 5000, 0, 60_000),
  };
}

/** Keep the unattended HTML helper local; never send forum sessions to a public proxy. */
export function validateHtmlSolverUrl(value: string): string {
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})(?:\/v1|\/)?$/.exec(value);
  if (!match || match[0] !== value || Number(match[2]) > 65535) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_HTML_SOLVER_URL must be an HTTP loopback URL with an explicit valid port and optional /v1 path.', { setting: 'UNDERC0DE_HTML_SOLVER_URL' });
  // Preserve an explicit :80 so validating the normalized URL is idempotent.
  return `http://${match[1]}:${Number(match[2])}/v1`;
}

/** Keep explicit attachment local, bounded and free of credentials or URL arguments. */
export function validateCdpEndpoint(value: string): { transport: 'http' | 'ws'; port: number } {
  const http = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value);
  const websocket = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.exec(value);
  const port = Number((http ?? websocket)?.[1]);
  if ((!http && !websocket) || port < 1 || port > 65535) throw new ForumError('INVALID_CONFIG', 'UNDERC0DE_CDP_ENDPOINT must be an explicit loopback HTTP endpoint or browser websocket on 127.0.0.1 with a valid port, without credentials, query or fragment.', { setting: 'UNDERC0DE_CDP_ENDPOINT' });
  return { transport: http ? 'http' : 'ws', port };
}

/** A local installed browser is used; no browser binary is downloaded implicitly. */
export function findChrome(config: Pick<Config, 'chromePath'>): string {
  const candidates = config.chromePath ? [config.chromePath] : platform() === 'win32' ? [
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ] : platform() === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ] : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  for (const candidate of candidates) {
    try { if (existsSync(candidate) && statSync(candidate).isFile()) return candidate; } catch { /* Try another supported local installation. */ }
  }
  throw new ForumError('BROWSER_NOT_FOUND', 'Install Chrome, Chromium or Edge, or set UNDERC0DE_CHROME_PATH to its executable. No browser is downloaded automatically.');
}
