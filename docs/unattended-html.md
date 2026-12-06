# Unattended native HTML

The HTML tools can read native forum pages without a manual browser verification step by using a **local FlareSolverr-compatible helper**. This is a separate transport, not the dashboard API disguised as HTML. It feeds the existing board, topic, message, reference, search-preflight and RSS parsers.

## Deployment

Start the pinned optional helper with Docker:

```sh
docker compose -f compose.html-solver.yaml up -d
```

The host binding is `127.0.0.1:8191`. The helper runs headlessly, restarts under Docker and does not expose its unauthenticated HTTP API to the network. A containerized MCP needs its own explicit loopback forwarding arrangement; the client deliberately rejects public solver URLs.

On Windows without Docker, an agent can install and launch the official prebuilt helper without an interactive window:

```powershell
powershell -NoProfile -File scripts/start-html-solver.ps1
```

The script downloads FlareSolverr **v3.5.2** into `%LOCALAPPDATA%/underc0de-mcp/flaresolverr-v3.5.2`, verifies the release archive's pinned SHA-256, starts it bound to loopback and checks readiness. `-Port` selects a different local port; `-InstallDirectory` selects an absolute installation directory. `-ArchivePath` can reuse an already downloaded archive, subject to the same hash check. Repeating the command reuses an already-ready v3.5.2 helper. Its reported `processId` can be stopped with `Stop-Process -Id <processId>`; this does not close an everyday browser. Run one helper per Windows account: concurrent helper installations can collide with upstream's shared patched ChromeDriver executable. The Windows helper is an independent process, not an installed service: rerun the launcher after reboot or process exit. The script does not change global MCP client settings.

Configure the MCP process using [the complete example](../mcp.solver.example.json):

```json
{
  "UNDERC0DE_TRANSPORT": "solver",
  "UNDERC0DE_HTML_SOLVER_URL": "http://127.0.0.1:8191",
  "UNDERC0DE_HTML_SOLVER_TIMEOUT_MS": "60000"
}
```

Restart the MCP process after changing its environment. `.env` files are not loaded automatically. A client tool-call timeout should allow the solver deadline plus at least ten seconds. The helper owns its own bundled browser; a Chrome installation, personal profile, debugging port, `open_session` or `auth` step is not required by this backend.

PowerShell live verification:

```powershell
$env:UNDERC0DE_TRANSPORT = 'solver'
$env:UNDERC0DE_HTML_SOLVER_URL = 'http://127.0.0.1:8191'
node dist/cli.js check
npm run test:live
```

For lazy fallback, use `UNDERC0DE_TRANSPORT=auto` with the same solver URL. HTTP success stays HTTP. A typed HTTP challenge/access denial switches to the helper without first launching or waiting for the ordinary browser. This is the recommended mode when an optional CDP endpoint is unavailable: a configured helper handles admission before that browser is needed. Restart the MCP connection to load the changed environment; an already-running process retains its old settings.

Explicit `browser` mode can recover `CHALLENGE_REQUIRED` through the configured helper, but browser startup/attachment failures such as `BROWSER_NOT_ATTACHABLE` retain their explicit error. Selecting `browser` continues to require its configured browser to start or attach; it does not promise an automatic switch for every startup failure. Use `auto` plus the helper for unattended fallback, or `solver` to require the helper directly. Without a configured helper, the original browser behavior remains unchanged. Explicit `http` mode never starts any helper or browser. API tools remain independent in every mode.

## Data and resource handling

Only the existing fixed-origin public read routes can reach the helper; no arbitrary URL, post operation, login, logout or download command is accepted. The only helper command sent is `request.get`. Each solve uses a temporary helper-owned browser, which FlareSolverr closes in its request cleanup. No shared user session is opened, copied or closed. The MCP never imports or returns helper cookies or raw driver errors.

Reads serialize, respect the configured pacing and use bounded in-memory HTML caching. `fresh: true` bypasses that cache. Both the streamed JSON envelope and decoded UTF-8 HTML have byte limits; request headers, body reads and an unresponsive helper are covered by a real deadline. There are no infinite solve/retry loops. Missing helpers, failed solves, authentication requirements and rate limits remain typed failures. An unresolved challenge is never cached as forum data.

Supported helper error envelopes are classified even when the helper returns HTTP 4xx/5xx: its known challenge deadline produces `HTML_SOLVER_TIMEOUT`, while other supported solve errors produce `HTML_SOLVER_FAILED`. Unreachable helpers, unsupported HTTP errors and non-JSON responses produce `HTML_SOLVER_UNAVAILABLE`; malformed protocol payloads remain explicit invalid-response errors. All diagnostic text is fixed and sanitized. A successful envelope carried by an HTTP error is never accepted as source evidence.

Successful sources report `transport: "solver_html"`, the normalized native forum URL and retrieval time. FlareSolverr 3.x's Selenium backend hardcodes `solution.status = 200`, so the MCP reports **`httpStatus: null` and `httpStatusSource: "unknown"`**, rather than calling that synthetic value an observed forum response. `session_status.htmlSolver` reports configuration, queue/cache counts and request count without starting a browser. Actual content readiness must be checked with `forum_status`.

Native forum search verification is separate from the outer Cloudflare challenge. If the SMF guest search form still requires a question/CAPTCHA, `SEARCH_VERIFICATION_REQUIRED` remains explicit and the bounded board-title search remains available. A successful outer solve does not grant private-board access, solve account authentication or guarantee permanent admission after upstream changes.

## Evidence and sources

Observed **2026-12-06** on the development machine: direct Node HTTP received HTTP 403 with `cf-mitigated: challenge`; a clean ordinary headless browser still returned `CHALLENGE_REQUIRED` after 30 seconds; a browser-impersonating HTTP trial also received the challenge. A clean FlareSolverr v3.5.2 temporary browser then returned the actual native directory in approximately **15.5 seconds**, with its Spanish forum title and real board containers, without an operator click, sign-in or pre-cleared personal profile. These are bounded live observations, not a permanent availability guarantee.

The initial sibling `unknowcheats-mcp` comparison used its ordinary manual-verification session path. That project subsequently added its own optional unattended helper for public reads; its authenticated/stateful operations retain their separate browser requirements. Earlier manual-session reports remain historical records.

The [real MCP stdio acceptance](html-solver-validation.json) passed **15 checks**, including 75 discovered directory entries, live board pagination, attributable topic/message reads, content continuations, references, bounded board-title search and RSS. Native guest full-text search returned its separate `SEARCH_VERIFICATION_REQUIRED` restriction; its continuation was skipped. There were no unrun checks or stderr diagnostics. No human verification or personal browser profile was used.

The [automatic-fallback acceptance](html-solver-auto-validation.json) separately exercises `auto` with a deliberately unavailable ordinary-browser endpoint. It verifies actual directory content through `solver_html`, the active solver backend and an unstarted ordinary browser. The official API client is not constructed by this check. Offline coverage includes failure sanitization, unresolved challenges, size/deadline limits, cache behavior, serialization, routing and one-time RSS viewer decoding.

Primary implementation references:

- [FlareSolverr v3.5.2 release](https://github.com/FlareSolverr/FlareSolverr/releases/tag/v3.5.2), including the release archive digest used by the Windows launcher.
- [Pinned FlareSolverr API documentation](https://github.com/FlareSolverr/FlareSolverr/blob/v3.5.2/README.md): `request.get`, `maxTimeout`, temporary versus named browser sessions.
- [Pinned service implementation](https://github.com/FlareSolverr/FlareSolverr/blob/v3.5.2/src/flaresolverr_service.py): temporary-driver cleanup and the synthetic Selenium HTTP status.
