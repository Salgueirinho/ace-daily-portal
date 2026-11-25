# Contributing

Thanks for helping. This is a small Bun + TypeScript project: no bundler, no framework, no
build step for the server, and vanilla JS for the UI.

## Setup

```bash
bun install
git submodule update --init   # vendor/ACEUIAppLoader reference (optional)
bun run dev                   # http://127.0.0.1:41920
```

The in-game app can be previewed at `http://127.0.0.1:41920/ingame/` without launching AC EVO.

## Before opening a pull request

```bash
bun run check                 # typecheck + format check + bun test
bun run coverage              # lcov + the coverage ratchet on decision-heavy modules
bun run doctor                # read-only install/bridge/auth check, if the game is installed
```

`bun run check` must pass. Run `bun run format` instead of hand-fighting whitespace. If you
touched the UI or the manifest, also run `bun run build:app-loader --install` and glance at
the game (or at `/ingame/`).

## Rules that save reviewers time

- **Parser changes need fixtures.** Add a case to `tests/fixtures/acevo/` only from public
  pages, with names/ids scrubbed. Never commit a signed-in capture or a real cookie.
  A new selector needs a test; a renamed selector needs a stale-markup test too. Selectors
  live in `ACEVO_SELECTORS` and `tests/selectors.test.ts` checks each one against a fixture.
- **Keep the in-game UI Gameface-safe.** Flexbox only (no grid, `gap`, `text-transform`,
  `:disabled`, `overflow: auto` scrolling or `Intl`), function expressions, no classes, no
  `this`. See the header of `src/ui/app/portal.js` and `CSS_PITFALLS` in
  `src/scripts/build-app-loader.ts`.
- **Do not fork `portal.js` for in-game fixes.** Browser and game share it on purpose.
- **Adding or renaming a UI file touches three places** (`assets.ts`, `ingame/app.json`,
  `SOURCES` in `build-app-loader.ts`); `tests/manifest.test.ts` will tell you.
- **Never test register/withdraw against the real acevo.gg account.** MCP mutations are gated
  behind `ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS` and `confirm: true`.
- **Never commit session data.** `src/server/data/session.json`, `races-cache.json` and
  `diagnostics/` are runtime files and gitignored.

## License

By contributing you agree that your changes are released under the project's MIT license.
