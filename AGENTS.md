# AGENTS.md

Bun + TypeScript companion app: scrapes acevo.gg into a local API/UI at `127.0.0.1:41920`, and ships a vanilla-JS portal that runs both in a browser and inside Assetto Corsa EVO (Coherent Gameface). Use Bun (`bun.lock`); there is no bundler or framework. Biome formats `src`/`tests` TypeScript and orders imports (`biome.json`; no lint rules). Tests are `bun:test` files in `tests/`, and CI (`.github/workflows/ci.yml`) runs `bun run check` and the coverage ratchet. Feature status and current priorities live in `ROADMAP.md`.

## Commands

```bash
bun install
git submodule update --init     # vendor/ACEUIAppLoader (loader reference; optional)

bun run server                  # HTTP server only
bun run start                   # setup + install into Saved Games\ACE, then server (side effects)
bun run dev                     # same server (imports src/server/index.ts) + vendor/verification banner; no watch/reload
bun run check                   # typecheck + format check + bun test; run after any parser/UI-manifest change
bun run format                  # Biome formats src/ and tests/ in place
bun run coverage                # lcov + line-coverage ratchet on decision-heavy modules; CI runs it
bun run test:coverage           # just the lcov report (`bun test --coverage` for the text table)
bun run typecheck               # bunx tsc --noEmit (covers src and tests)

bun run src/scripts/test-mcp.ts # MCP smoke test; server must already be running
bun run doctor                  # read-only: paths, install, bridge, logs, auth, server, startup
bun run doctor --live           # + two anonymous acevo.gg GETs to check the parser (opt-in network)
bun run release:check v0.2.0    # is this tag releasable? (the release workflow runs it)
bun run release:stamp v0.2.0    # write the tag's version into package.json + app.json; never commit that
bun run release:notes v0.2.0    # the CHANGELOG section, the fallback for empty release notes
bun run cli install             # install/update the in-game app
bun run cli uninstall --yes     # remove the app folder + marker (keeps the loader)
bun run cli startup on|off      # launch-at-login entry (Startup shortcut / LaunchAgent / autostart)
bun run cli auto-update on|off  # automatic updates (settings.json), default on
bun run cli steam-launch         # show the Steam launch option (--write adds it or writes the Proton wrapper, --remove)
bun run cli diagnostics         # save a sanitized support bundle (--print to stdout)
bun run cli update              # check GitHub releases for a newer companion
bun run build:app-loader --install
bun run build:exe               # single-file dist/DailyPortal.exe (PE metadata when built on Windows)
bun run build:linux             # single-file Linux x64 + arm64 binaries for the release tarballs
bun run build:macos             # not released; ad-hoc signed when built on macOS
bun run build:binaries <target> # any row in src/server/release-assets.ts
bun run discover
```

- `dev` and `start` are not watch modes: both run the server until killed.
- `start` and `build:app-loader --install` write into `Saved Games\ACE` and only run after the game has been launched once.
- Save-folder detection lives in `src/server/discovery.ts`: `ACE_SAVED_GAMES_DIR` overrides it everywhere (server, installer, build scripts), and on Linux it checks each Steam library's Proton `compatdata/3058630` prefix before `~/Saved Games/ACE`.

## Wiring

- `src/server/index.ts` is the router and calls `Bun.serve` when imported. Importing it from a script binds port 41920 and keeps the process alive.
- `src/server/entry.ts` is the packaged entry: `--steam-run` (Steam's wrapper mode, `steam-run.ts`) is decided there, before anything that touches disk or network loads, because the game has to start whatever happens to the companion. Everything else goes to `main.ts`.
- The packaged Windows exe is built with `--windows-hide-console`: no prompts, no console (`WINDOWLESS` in `main.ts`). Questions live on `/setup` (`src/ui/app/setup.html` + `src/server/setup.ts`), fatal problems use `messageBox()`, output goes to `companion.log`, and commands like `--version` attach to the caller's terminal (`windows-native.ts`). `/api/setup*` answers only our own page (Host and Origin); keep it that way, it installs files and edits Steam's settings. `src/scripts/build-icon.ts` draws `icon.ico`; a test keeps the committed file in step.
- `src/server/main.ts` is the packaged companion / `bun run start` wrapper: installs the app, offers the ACE UI App Loader (SHA-256 checked against the release asset's digest), checks for a newer release, then imports `index.ts` and starts the Windows tray. `--version`, `--help` and `--steam-launch [--write]` exit before setup; the last one shares `src/server/steam-launch.ts` with the CLI. It exits if `/health` says a server is already running.
- `src/server/startup.ts` writes launch-at-login entries (Startup `.lnk` via PowerShell, macOS LaunchAgent plist, Linux autostart `.desktop`); `--startup`/`--no-startup` and `cli startup` use it. A packaged Linux build writes `Terminal=false` and logs to `companion.log`; a source checkout keeps the terminal. `src/server/tray.ts` keeps a PowerShell NotifyIcon alive and reads `action open|update|quit` from its stdout; it is Windows-only by design and failures only disable it.
- `src/server/update-check.ts` queries `Salgueirinho/ace-daily-portal` releases (6 h cache, `null` when unknown) for `/api/update`, the footer badge and the tray. `src/server/update-apply.ts` picks this platform's asset from `src/server/release-assets.ts`, stages it (SHA-256 against `SHA256SUMS.txt`, GitHub hosts only), writes `update/install.cmd` or `update/install.sh` for the swap on quit, and re-executes after a hard-kill fallback. `src/server/settings.ts` owns `settings.json` (`autoUpdate`, `quitWithGame`). `src/server/presence.ts` watches AC EVO's process for "close with the game"; `src/server/launch-options.ts` builds the Steam lines. `--steam`/`--login` make `main.ts` non-interactive (no prompts, exit 0 when already running, `companion.log`) and `POST /api/watch` hands a Steam launch over to a companion started at login.
- `src/server/acevo.ts` is HTML scraping (CSS classes, CSRF, race status, results/standings); `api.ts` holds the shared race/results caches plus an offline race snapshot; `auth.ts` persists the session (atomic write, 0600 where possible). Result history lives at `/drivers/me/results` (signed in); classifications and standings are public. A parse that finds event links/race rows but no readable cards/rows raises `ParserStaleError`; `listDailyRaces` turns that into `stale: true` and the portal shows **ACEVO.GG CHANGED** instead of an empty list. Do not swallow it into `[]`.
- `src/server/diagnostics.ts` builds the local support bundle (`/api/diagnostics`, `/api/diagnostics/copy`, `cli diagnostics`, footer button): doctor output + game log `[DailyPortal]` lines + `companion.log`, all passed through `redactDiagnostics()`. Never add `session.json`, cookies, join strings or server addresses to it. Diagnostics always runs the offline doctor; `--live` is opt-in only.
- `src/server/install.ts` verifies the App Loader zip against GitHub's published SHA-256 and records the installed release in `loader.json` (tag, game build, digest, date). `doctor`/diagnostics print that pair; `docs/COMPATIBILITY.md` is seeded from it. Keep the metadata write best-effort: it must never fail an install.
- `src/server/acevo.ts` exposes `checkParserHtml()` (pure, fixture-tested) and `checkParserLive()` (anonymous) for `doctor --live`; do not put a live check on the diagnostics path.
- `src/server/http.ts` is GET-only retry/backoff (429/5xx); never retry register/withdraw POSTs.
- `src/server/notifications.ts` computes transition events (registration just opened, server appeared, 10-minute warning); `desktop-notify.ts` sends toasts via PowerShell/osascript/notify-send. `index.ts` refreshes them every 15 s; the bridge snapshot carries `notifications.events` for the in-game toasts.
- `src/server/mcp.ts` creates one `McpServer` + transport per MCP session; tools are registered in `createMcpServer()`.
- `.github/workflows/release.yml` runs on `v*`/`0.2.0`-style tags (pushed, or created by publishing on the Releases page) and on `workflow_dispatch` (Actions → Release → Run workflow), where `tag` is required and `draft` defaults to true. The tag is the version: `release:check` validates it against the published releases, the tag (if it exists) must point at the commit being built, and every job runs `release:stamp` before it checks or builds. It runs `bun run check`, builds the Windows exe on `windows-latest` (for real PE metadata), the Linux x64/arm64 tarballs and gzipped updater assets, plus the app-loader zip on `ubuntu-latest`, optionally signs the exe with SignPath, and creates/updates the release with `SHA256SUMS.txt` computed after signing. An existing release keeps its title and notes; empty notes come from `CHANGELOG.md`, else GitHub's generated notes. A draft waits for review in the Releases UI; a tag push publishes immediately, and the `plan` job skips a push whose release already has every file (a published draft). `src/scripts/release.ts` implements the checks. `docs/CODE_SIGNING.md` covers the signing setup and fallbacks.
- `src/ui/app/portal.js` + `portal.css` are shared by browser and game. `src/ui/ingame/dailyportal.js` is the loader adapter (F7 launcher, file bridge). Don't fork the shared portal for in-game fixes.
- In game, `portal.js` polls `navigator.getGamepads()` while visible (menus only; the adapter passes `controller: false` on the HUD page so the pad cannot also drive the car): the D-pad or left stick moves an `.is-pad-focus` ring over `[data-action]` elements, A clicks and B backs out. A new in-game action must carry `data-action` to be reachable; hidden/disabled ancestors keep it out of the ring. The register form is prefetched when a race detail renders (`FORM_TTL_MS`, 60 s) and the API fetches the offcanvas form directly (`getRegistrationForm`), so keep both when touching that flow. Race-server passwords are never rendered: the join string carries them to AC EVO.
- In-game pages have no network access. Data flows via `src/server/bridge.ts`: server writes `bridge.json` into the app folder; game writes requests to `ui_storage.uistorage` under `dailyportal.outbox`. `/ingame/` previews this in a browser and posts to `/dev/outbox`.

## Gotchas

- **Adding/renaming a UI file touches three places**: `src/server/assets.ts` (`WEB_FILES`/`APP_FILES`), `src/ui/ingame/app.json`, and the `SOURCES` map in `src/scripts/build-app-loader.ts`. Miss one and the exe/install silently omits or 404s it.
- Port `41920` comes from `src/server/config.ts`; `ACE_DAILY_PORTAL_PORT` overrides it everywhere (`server`, `main`, `doctor`, `test-mcp`, CORS), but `.claude/launch.json` still names 41920.
- **Release asset names live in `src/server/release-assets.ts`**: the build script, the updater and `.github/workflows/release.yml` all use that table. A new platform is a row plus a build job; the tarballs must keep the executable bit (use `tar`, not `zip`). The updater downloads the raw exe on Windows and `<asset>.gz` elsewhere (the tarball is only the first-install package); publish both and checksum both. Windows builds on `windows-latest` because Bun only accepts `--windows-title`/`--windows-version` there. `MAX_UPDATE_BYTES` must stay above the ~110 MB exe.
- Signing is off unless the repository variable `SIGNPATH_ENABLED=true` and the SignPath organization/project/policy variables plus `SIGNPATH_API_TOKEN` exist; the release then waits for manual approval and verifies with `Get-AuthenticodeSignature`. See `docs/CODE_SIGNING.md`. Do not generate `SHA256SUMS.txt` before signing.
- macOS is not in a release: AC EVO has no native macOS build. `build:macos` exists for a future artifact and ad-hoc signs on a Mac; do not promise parity.
- `src/ui/ingame/app.json` `version` is what the installer reports — it must match `package.json`, and `tests/manifest.test.ts` enforces that plus the `assets.ts`/`SOURCES` registration.
- **Never commit a version bump.** `package.json` and `src/ui/ingame/app.json` stay on `0.0.0` (`DEV_VERSION` in `update-check.ts`); the release tag sets the version. A development build is never offered an update, does not replace itself, and always copies itself to the exe's fixed place. Stamp a version locally to rehearse updates.
- In-game UI must stay Gameface-safe (see the header of `portal.js` and `CSS_PITFALLS` in `build-app-loader.ts`): flexbox only, no grid/`gap`/`text-transform`/`:disabled`/`overflow: auto` scrolling/`Intl`; function expressions, no classes, no `this`.
- Source edits to `src/ui` do not reach the game until you run `bun run build:app-loader --install` (or `bun run start`). In-game logs: search `[DailyPortal]` in `Saved Games\ACE\Logs`.
- **Windows helpers**: spawn console tools with `windowsHide: true`, and never pass PowerShell `-WindowStyle Hidden` (the child shares the companion's console, so it hides our window). `install.cmd` gets its paths through `DP_UPDATE_*` environment variables (cmd reads batch files in the OEM code page) and calls System32 tools by full path. `pendingUpdate()`, not `readStaged()`, decides what may be installed. In Bun, `proc.killed` is true after any exit (use `signalCode`), and `prompt()` returns `null` for a plain Enter (it does not mean "cancelled").
- **Steam's `localconfig.vdf`** is another program's file: only `src/server/steam-config.ts` may write it, only after a player's yes, never with Steam running, and every byte except AC EVO's `LaunchOptions` must survive. Test with `ACE_STEAM_DIR` pointing at a copy; never against the real folder. `src/server/installed-exe.ts` owns the exe's fixed place; launch options and shortcuts must use `companionExe()`/`ensureInstalledExe()`, not `process.execPath`.
- `.gitattributes` forces LF; Biome and the workflow test fail on CRLF.
- Mutating HTTP routes reject non-allowlisted `Origin`s (`ALLOWED_ORIGINS` in `index.ts`); requests without `Origin` (CLI, MCP, bridge) pass.

## Safety / data

- `src/server/data/session.json` (or `%LOCALAPPDATA%\ACE Daily Portal` when compiled) holds live acevo.gg cookies. It is gitignored but may exist locally: never print, copy, commit, or expose it.
- Diagnostics are local-only: the companion writes `diagnostics/diagnostics-*.txt` and never uploads it. Redaction is a hard rule (see `tests/diagnostics.test.ts`).
- Don't hit register/withdraw against the real acevo.gg account while testing. MCP mutations require `ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS=true` plus `confirm: true` and stay blocked otherwise.
- `dist/` and `*.kspkg` are generated; don't hand-edit. No stock game assets are extracted or committed.
- `vendor/` submodules are third-party checkouts; leave them alone (their own `AGENTS.md`/`CLAUDE.md` do not apply here).
- Test isolation override: `ACE_DAILY_PORTAL_DATA`; sign-in tracing: `DP_SIGNIN_DEBUG`.
- `ACE_DAILY_PORTAL_OPEN_BROWSER=off` keeps the companion from opening browser tabs (tests, headless runs).
- `ACE_DAILY_PORTAL_UPDATE_CHECK=off` skips the GitHub release lookup; `ACE_DAILY_PORTAL_TRAY=on|off` forces the tray (the packaged exe has it on by default, a source checkout off).
- `src/server/data/races-cache.json` is the last successful race list (offline start). It is runtime data, gitignored, written 0600, keyed by a hash of the cookies (never the cookies themselves), and may contain server details. Delete it to force a fresh fetch.
- `src/server/data/settings.json` (or `%LOCALAPPDATA%\ACE Daily Portal`) holds `autoUpdate` and `quitWithGame`; it is gitignored and safe to delete (defaults are both on). The update staging folder is `update/` beside it, and an installed update keeps the previous exe as `<exe>.bak`.
- `loader.json` (same folder) records the installed App Loader release and game build for doctor/diagnostics; gitignored and safe to delete (it is rewritten on the next loader install).
- `src/server/data/notifications.json` holds seen event ids; it is gitignored and safe to delete (that re-arms current warnings once). Desktop notifications are transition-based, so do not add code that fires on every refresh.
- Set `ACE_DAILY_PORTAL_NOTIFICATIONS=off` when running the server for development if you do not want real toasts.

## Tests

- `bun test` runs `tests/*.test.ts`. The acevo.gg parser tests use public-page fixtures in `tests/fixtures/acevo/` with a fixed `NOW`; keep fixtures anonymous and never add signed-in captures. Synthetic fixtures (register form, practice lobbies, race server, signed-in rows) are labelled as such and carry fake ids only.
- `tests/selectors.test.ts` is the markup contract: every selector in `ACEVO_SELECTORS` must match a committed fixture, and `acevo.ts` may not use a raw selector literal. A new selector needs a fixture before it ships.
- `tests/ui.test.ts` drives the real `portal.js`/`dailyportal.js` in happy-dom: filters, detail selection, the car picker (prefetch, confirmation and controller input), withdraw and grid lock, results/classification/standings/pagination, sign-in prompts, error toasts and offline/reconnect.
- `tests/manifest.test.ts` guards the three-place UI registration and the `app.json`/`package.json` version.
- `tests/notifications.test.ts` covers the transition rules and platform command shapes without spawning a real toast.
- `tests/settings.test.ts`, `tests/update-apply.test.ts` (checksums, per-platform staging, the Windows batch script and the POSIX `install.sh` swap, with injected platform/fs) and `tests/presence.test.ts` (the quit decision, not a real process) cover the companion lifecycle; `tests/install.test.ts` covers the zip reader (`src/server/zip.ts`); `test.if(win32)` tests run the real swap script, process probe and Startup shortcut; `tests/release-assets.test.ts` guards the asset table and Windows build flags; `tests/release-workflow.test.ts` guards the triggers, the version stamp in every job and the asset list; `tests/launch-options.test.ts` covers the Steam quoting and merging, `tests/steam-launch.test.ts` the VDF edit, setup's question, undo and the exe's fixed place; `tests/diagnostics.test.ts` covers the redaction rules.
- `bun run coverage` writes `coverage/lcov.info` and enforces `COVERAGE_BUDGET` in `src/scripts/coverage.ts` (line coverage for `acevo.ts`, `bridge.ts`, `diagnostics.ts`, `notifications.ts`, `update-apply.ts`). Raise a floor when tests land; lower one only with a reason in the same commit.
- Add parser coverage for any new selector rather than only manual `debug-*.ts` dumps, including a stale-markup case (rename the class) so a silent empty list fails CI.

## Verify

1. `bun run check`
2. `bun run coverage`
3. `bun run doctor` (read-only; no cookies printed)
4. Start `bun run server`, then `curl http://127.0.0.1:41920/health` and `/api/daily-races`
5. Check `/` and `/ingame/` (F7 preview) in a browser
6. `bun run src/scripts/test-mcp.ts` for MCP
7. `bun run build:linux && ./dist/DailyPortal-linux-x64 --version` (the release path)
8. For the game: rebuild/install, launch AC EVO, check the `[DailyPortal]` log lines

`src/scripts/debug-*.ts` fetch live acevo.gg pages for selector work; they need a stored session and write HTML dumps.
