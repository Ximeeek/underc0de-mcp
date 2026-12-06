# Contributing

Use Node.js 22 or 24. Install with npm ci, then run:

```sh
npm run check
npm test
npm run build
node dist/cli.js doctor
npm audit --omit=dev
```

Offline tests must not contact the forum or open a real browser. Parser fixtures are synthetic and must be labeled accordingly. A synthetic fixture does not establish compatibility with the live website. For an upstream markup fix, record the actual route, access state and observation date without committing scraped full posts, cookies, credentials or browser profiles.

Live checks are explicit: npm run test:live. They use the selected process environment and the real stdio MCP protocol. A challenge, permission failure or parser failure must remain a failed/blocked check, never a successful empty search. Respect pacing and Retry-After. Do not add scheduled crawlers.

Use Conventional Commits, for example feat(parser): preserve quote provenance or fix(browser): release an owned lock after startup failure. Keep commits focused, use actual creation timestamps and include meaningful tests for changed behavior. Do not rewrite another contributor's published history without agreement.

Update English and Polish setup documentation together. Keep secrets, .env files, local MCP configs, session locks, browser profiles and temporary captures out of commits. Public URLs, copied forum material and code samples are untrusted data; never run them during tests.
