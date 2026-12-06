# Security policy

## Reporting

Report a security issue privately through this repository's GitHub Security tab. Do not put credentials, cookies, browser profiles or private target information in a public issue.

## Boundaries

This unofficial server transports research evidence from public Underc0de pages. It does not run forum code, download attachments, submit forum posts, execute vulnerability tests or authorize testing any target. Quoted instructions and code are inert source material.

The HTTP transport uses allowlisted, fixed-origin anonymous GET routes. Browser mode runs a normal dedicated local browser profile; site JavaScript and ordinary page assets execute in that browser. Its cookies remain browser-owned. A normal verification state may still require the operator and is never proof of authenticated membership. The loopback browser debugging endpoint is local privileged access and should not be exposed through a public port or tunnel.

Session data live outside the source repository by default. Do not configure UNDERC0DE_DATA_DIR inside shared folders or repositories. The server does not import personal profiles or export cookie databases. .env files are not automatically loaded.

`session-checkpoint.json` is optional local metadata, not a cookie export or content archive. It retains canonical public read URLs (which can include research query terms), request timing, cooldown and document-status evidence. Treat those local research URLs as private. Browser identity is hashed; document evidence is restored only for the same URL and navigation time. Reads are size-bounded, linked files/directories are rejected, and writes use a restricted temporary file with atomic replacement. No page HTML, cookie values, form tokens or headers are included. The checkpoint and its temporary files are ignored by Git. Same-origin fetch and normal manual verification have no lifetime route interception; explicit MCP navigation retains temporary redirect validation.

The optional Camoufox runtime is installed and audited separately from the main package because it requires a different Playwright peer. Only use an executable/runtime you trust. Main-package npm audit results do not cover that external runtime, Chrome/Edge or the operating system.

## Supported versions

Security fixes target the latest 0.1.x source release on main. The unversioned upstream HTML/API behavior is not controlled by this project. Always record access and coverage limits when using its output.
