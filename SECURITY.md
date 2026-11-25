# Security

## Reporting a vulnerability

Please use GitHub's **private security advisory** on this repository
(*Security → Advisories → New draft security advisory*) rather than a public issue. Include
the version, platform, and the smallest reproduction you can.

## What this project handles

- **An acevo.gg session cookie.** It is stored in `session.json` under
  `%LOCALAPPDATA%\ACE Daily Portal` (or `src/server/data` in a checkout), written atomically
  with `0600` where the platform supports it. It is only ever sent to `acevo.gg`.
- **A loopback-only HTTP server** at `127.0.0.1:41920`. Mutating routes reject a foreign
  `Origin`; requests without an `Origin` (CLI, MCP, the in-game file bridge) are local and
  allowed. The server never listens on another interface.
- **A local diagnostics file** written on request. It is sanitized (cookies, tokens, join
  strings, server addresses, passwords and account paths are redacted) and never uploaded.
  Review it before attaching it to a public issue.

## Out of scope

- Bugs in AC EVO, Coherent Gameface, the ACE UI App Loader or acevo.gg itself.
- Anything that requires an already-compromised user account or physical access to the PC.
- The ToS position of scraping acevo.gg pages; see the README's limitations.
