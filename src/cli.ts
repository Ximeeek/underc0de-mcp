#!/usr/bin/env node
import { setTimeout as delay } from 'node:timers/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readAuthStatus } from './auth.js';
import { loadConfig } from './config.js';
import { errorDetails, ForumError } from './errors.js';
import { createServer, VERSION } from './server.js';

async function main() {
  const command = process.argv[2] ?? 'serve';
  if (['--help', '-h', 'help'].includes(command)) { console.log('underc0de-mcp ' + VERSION + '\n\nCommands:\n  serve          Start the stdio MCP server (default)\n  doctor         Validate local configuration without network\n  check-api      Verify actual official API topic data, without a browser\n  check          Verify the optional native HTML forum directory\n  auth           Open the dedicated visible verification session\n  close-session  Close a managed browser or detach from an attached one\n  --version      Print the version\n\nNode.js >=22. API tools do not require a browser. See README.md for optional HTML prerequisites.'); return; }
  if (['--version', '-v'].includes(command)) { console.log(VERSION); return; }
  if (!['serve', 'doctor', 'check', 'check-api', 'auth', 'close-session'].includes(command)) throw new ForumError('INVALID_ARGUMENT', 'Unknown command. Use --help.');
  const config = loadConfig(command === 'auth' ? { ...process.env, UNDERC0DE_TRANSPORT: 'browser', UNDERC0DE_HEADLESS: 'false', UNDERC0DE_KEEP_BROWSER_ALIVE: process.env.UNDERC0DE_BROWSER_ENGINE === 'camoufox' ? 'false' : 'true' } : process.env);
  if (command === 'doctor') { console.log(JSON.stringify({ ok: true, version: VERSION, node: process.version, config: { ...config, ...(config.attachProfileDir ? { attachProfileDir: '[configured personal profile]' } : {}), ...(config.cdpEndpoint ? { cdpEndpoint: '[configured loopback endpoint]' } : {}) }, dotenvAutoload: false, persistentContentStorage: false, browserProfileContainsPrivateSessionData: true }, null, 2)); return; }
  const { server, forum, transport, api } = createServer(config);
  if (command === 'check-api') { try { console.log(JSON.stringify({ ok: true, data: await api.status(true) }, null, 2)); } finally { await server.close(); } return; }
  if (command === 'close-session') { try { console.log(JSON.stringify({ ok: true, data: await transport.closeSession() }, null, 2)); } finally { await server.close(); } return; }
  if (command === 'check') { try { console.log(JSON.stringify({ ok: true, data: await forum.status(true) }, null, 2)); } finally { await server.close(); } return; }
  if (command === 'auth') {
    let stopped = false;
    const stop = () => { stopped = true; };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
    try {
      const initialState = await readAuthStatus(() => transport.openSession());
      let previous = initialState ? JSON.stringify(initialState) : null;
      if (previous) console.log(previous);
      process.stderr.write('Complete any normal site verification in this dedicated browser. Press Ctrl+C before connecting MCP. No automated challenge interaction is performed.\n');
      while (!stopped) {
        await delay(1000);
        const state = await readAuthStatus(() => transport.sessionStatus());
        if (!state) continue;
        const current = JSON.stringify(state);
        if (current !== previous) { console.log(current); previous = current; }
        if (state.state === 'not_started') break;
      }
    } finally { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, stop); await server.close(); }
    return;
  }
  const io = new StdioServerTransport();
  await server.connect(io);
  let shutdown: Promise<void> | undefined;
  const stop = () => {
    shutdown ??= server.close();
    void shutdown.catch(error => { process.stderr.write(JSON.stringify({ ok: false, error: errorDetails(error) }) + '\n'); process.exitCode = 1; });
  };
  // MCP clients close stdin before escalating to process termination. On Windows a
  // forced SIGTERM skips asynchronous cleanup, leaving a stale session lock.
  process.stdin.once('end', stop);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
}
main().catch(error => { process.stderr.write(JSON.stringify({ ok: false, error: errorDetails(error) }) + '\n'); process.exitCode = 1; });
