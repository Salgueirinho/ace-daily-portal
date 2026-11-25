# Roadmap

Feature map and delivery plan for the ACE Daily Portal. Verified against the code on
2026-11-25. Keep this file honest: move items only when the linked code exists and
`bun run check` passes.

Status: ✅ shipped · ⚠️ partial / placeholder · 🚧 stub · ❌ absent

Track A (ACE UI App Loader) is the only in-game integration. Native main-menu `.kspkg`
injection is retired — see [Decisions](#decisions).

## Product loop

Browse acevo.gg daily races → sign in with Steam → register/withdraw (with car choice) →
see the server when it opens → join from the menus. The same portal runs in a browser and
inside AC EVO through the ACE UI App Loader.

---

## Feature map

### Race data and registration (`src/server/acevo.ts`, `api.ts`, `types.ts`)

| Feature | State |
|---|---|
| Daily race list: series, track/layout, class, conditions, duration, start, driver count | ✅ |
| Status transitions (`open`, `scheduled`, `closed`, `in_progress`, `registered`) and registration window | ✅ |
| Signed-in registrations and registration-page links | ✅ |
| Practice lobbies (name, password, `join:` string) | ✅ |
| Race server reveal + countdown + 15 s retry around opening | ✅ |
| Car picker from acevo.gg's form (CSRF, selected car) | ✅ |
| Register/withdraw with immediate cache patch + background confirmation | ✅ |
| Shared race cache (30 s fresh / 10 min stale), event-page cache, generation guard | ✅ |
| Stale-markup detection (event links/table without readable rows → explicit error, never a silent empty list) | ✅ |
| `splits`, `maxEntries`, `gridRatingMin/Max`, `car` in the list | ⚠️ always `0` / `""` |
| My results history (`/drivers/me/results`, paginated) | ✅ |
| Race classification (full field, best lap, points) and season standings | ✅ |
| Driver profile | ❌ |

### Authentication (`auth.ts`, `steam-login.ts`, `login.html`)

| Feature | State |
|---|---|
| One-click Steam sign-in (throwaway Chromium/Firefox profile, CDP/BiDi, cleanup) | ✅ |
| Cookie verification before storing; expiry detection; sign-out | ✅ |
| Fallback: raw cookies, `Cookie:` line, or full *Copy as cURL* | ✅ |
| Explicit expiry metadata (`expiresAt`) | ⚠️ read but never written |
| Encrypted / OS-keychain session storage | ❌ plaintext JSON (0600 where supported) |

### HTTP API, MCP, CLI

| Feature | State |
|---|---|
| REST: health, auth, races, results/classification/standings, register-form, register, withdraw, clipboard, diagnostics | ✅ |
| Loopback-only bind; origin allowlist for mutations | ✅ |
| MCP: 11 tools + 2 resources, mutations gated by env + `confirm` | ✅ |
| CLI: server/dev/build/discover/install/uninstall/doctor/diagnostics/races/results/auth/mcp | ✅ |
| Retry/backoff/429 handling for acevo.gg | ✅ GET only |
| Offline snapshot of the last race list | ✅ 6 h |
| Multiple simultaneous MCP clients | ✅ one server/transport per session |
| Graceful shutdown (`bridge.stop()`, SIGINT/SIGTERM) | ✅ |
| MCP tools for car list/register-form/join string | ✅ form; join via race data |

### Portal UI (`src/ui/app/portal.js`, `portal.css`)

| Feature | State |
|---|---|
| UP NEXT and BY SERIES views; hero countdown; clock/status bar | ✅ |
| Filters: ALL / OPEN / MY RACES + car class; persisted prefs | ✅ |
| Detail panel/sheet with phase timeline, driver pips, actions | ✅ |
| Register (car modal) and withdraw (confirmation) | ✅ |
| Sign-in modal (Steam, cancel, fallback) and sign-out | ✅ |
| Server cards, race-server countdown, join/launch, copy join string | ✅ |
| Ticks, phase re-render, toasts, skeleton/empty/error states | ✅ |
| Stale-markup banner with **COPY DIAGNOSTICS** | ✅ |
| Keyboard navigation (browser only; arrows drive the car in game) | ✅ |
| Search, favorites/pins, saved filter presets | ❌ |
| RESULTS view: history, classification, series standings, load more | ✅ |
| Notifications: server open, 10-minute warning, registration open | ✅ desktop + in-game |
| Localization | ❌ English only (Gameface blocks `Intl`) |

### In-game app (`src/ui/ingame/*`, `bridge.ts`)

| Feature | State |
|---|---|
| Loader app on every page; menus + HUD; drawer integration | ✅ |
| Launcher with next-race countdown; configurable key/corner/visibility | ✅ |
| File bridge: heartbeat/snapshot `bridge.json` + `ui_storage` outbox (protobuf) | ✅ |
| Offline detection and recovery | ✅ |
| Auto-join via `UIGameModeEvent` from menu pages; clipboard fallback | ✅ |
| Toast notifications from `bridge.json`; options switch | ✅ |
| Browser preview of the in-game transport (`/ingame/`, `/dev/outbox`) | ✅ |
| Join while in a session; gamepad opening | ❌ |

### Diagnostics and support (`diagnostics.ts`, `doctor.ts`, portal footer)

| Feature | State |
|---|---|
| `bun run doctor` (read-only, redacted) | ✅ |
| Sanitized bundle written beside the session (`POST /api/diagnostics`, `cli diagnostics`) | ✅ |
| **DIAGNOSTICS** in the portal footer: copies it in game, saves it in the browser | ✅ |
| Redaction: cookies, tokens, join strings, server addresses, passwords, account paths | ✅ tested |
| Stale-markup error surfaces the diagnostics action in the UI | ✅ |
| `doctor --live` parser canary (two anonymous GETs; plain doctor stays offline) | ✅ |
| Tested game build ↔ ACE UI App Loader matrix ([docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)) | ✅ seeded; rows marked expected until confirmed |
| Loader check before install (SHA-256 from the release asset digest; size when absent) | ✅ |
| Installed loader + game build recorded (`loader.json`) and shown by doctor/diagnostics | ✅ |

### Packaging, distribution and trust (`install.ts`, `build-*.ts`, `main.ts`)

| Feature | State |
|---|---|
| Single-file exe with embedded UI | ✅ |
| Install/update in-game app + required empty video-preset marker | ✅ |
| Detect game build from logs; find/download the matching App Loader | ✅ matching build; SHA-256 from the GitHub asset digest (size fallback) |
| Warn about competing UI mods | ✅ |
| App Loader packaging with Gameface CSS pitfall warnings | ✅ |
| AC EVO path discovery (Steam libraries, Flatpak/Snap) | ✅ |
| Uninstall/repair command | ✅ uninstall; install is idempotent repair |
| Auto-update + release workflow | ✅ tag → exe + app-loader zip + SHA256SUMS; `/api/update`; verified download + install on quit |
| Tray icon + launch at login (Windows; plist/autostart elsewhere) | ✅ |
| Steam launch option + close with the game (`--steam`, `cli steam-launch`) | ✅ |
| Proton/Linux save-path auto-detection | ✅ |
| Clipboard join outside Windows | ✅ pbcopy / wl-copy / xclip / xsel |
| Repository license | ✅ MIT |
| Signed Windows binary (SmartScreen) | ⚠️ SignPath hook in the release workflow; certificate/approval pending |
| Prebuilt Linux companion (no Bun for users) | ✅ build/release pipeline, self-update, `--steam-launch`; first artifact on the next tag |
| Prebuilt macOS companion | ❌ not shipped (AC EVO has no native macOS build) |
| Linux feature parity (self-update, startup, presence, notifications, in-game install) | ✅ tray is Windows-only by design |

### Developer experience

| Feature | State |
|---|---|
| Typecheck (`bun run typecheck`) | ✅ |
| Parser/bridge/auth/manifest/results/startup/update/release/diagnostics tests (`bun test`) | ✅ 23 suites |
| Stale-markup tests for the race list, schedule, classification and standings parsers | ✅ |
| CI on push/PR | ✅ GitHub Actions (check + coverage ratchet) |
| Manifest/version drift guard | ✅ `tests/manifest.test.ts` |
| Release workflow, version from the tag | ✅ `release.yml`, `release:check`, `release:stamp` |
| `CONTRIBUTING.md`, `SECURITY.md`, issue/PR templates | ✅ bug template; no PR template yet |
| Headless UI tests for `portal.js` / `dailyportal.js` | ✅ flows in `tests/ui.test.ts`: filters, detail, register/withdraw, results, offline/reconnect, errors, launcher/key/bridge/notifications |
| Coverage ratchet (`bun run coverage`) | ✅ line floors on `acevo`, `bridge`, `diagnostics`, `notifications`, `update-apply`; CI runs it |
| Formatter (`bun run format`, enforced by `check`) | ✅ Biome, formatting + import order, no lint rules |
| Selector contract (`tests/selectors.test.ts`) | ✅ every `ACEVO_SELECTORS` entry matches a fixture; no raw literals in `acevo.ts` |
| Fixture coverage for login-only markup | ⚠️ synthetic only |

---

## Roadmap

### Phase 0 — Protect the core ✅

- [x] Parser fixture tests against real public acevo.gg pages (`tests/fixtures/acevo/`)
- [x] Pure-function tests: bridge protobuf/outbox, cookie parsing, status mapping
- [x] Manifest guard: `app.json` ↔ `assets.ts` ↔ build `SOURCES` ↔ `package.json` version
- [x] `bun run check`, CI workflow, tests included in typecheck
- [x] Docs reconcile: remove stale in-game WebView plan, document env overrides, test command
- [x] Single-source the MCP server version from `package.json`
- [x] Retire Track B: delete `build-kspkg.ts`, its CLI/MCP hooks and its vendor submodules

**Done when:** a parser or manifest regression fails CI. (Met.)

### Phase 1 — Reliability and reach

- [x] **Proton/Linux paths** — detect Steam libraries (incl. Flatpak/Snap) and their `compatdata/3058630` prefixes; `ACE_SAVED_GAMES_DIR` is honored by the server and both build scripts.
- [x] **Network resilience** — GET-only retries with jittered backoff, 429/5xx and `Retry-After`; the last race list is saved for offline starts (6 h).
- [x] **Stale-markup detection** — event links with no cards, schedule tables with unreadable rows, missing result/standings tables. The API carries `stale: true`, the portal shows **ACEVO.GG CHANGED** with diagnostics, and cached data still renders.
- [x] **Parser canary** — `doctor --live` fetches the public daily page and one event page, reports event/row counts or the `ParserStaleError`, and keeps plain `doctor` offline and read-only. `checkParserHtml()` is fixture-tested.
- [ ] **Session lifecycle (remaining)** — `expiresAt` is still reactive (acevo.gg rejection); no OS credential store.
  - [x] Atomic session write; `0600` where the platform supports it.
  - [x] Offline race cache keyed by a cookie hash (cookies never duplicated), written `0600`.
- [x] **MCP correctness** — one server/transport per session (two-client test), `get_registration_form`; join strings already ride on the race data.
- [x] **Lifecycle hygiene** — SIGINT/SIGTERM stop the bridge and listener.
  - [x] `/dev/outbox` reviewed: origin-gated like other mutations and required by the `/ingame/` preview; kept.
- [x] **Installer hardening** — download retries, zip path-traversal check, uninstall command, repair via idempotent install, cross-platform clipboard.
  - [x] App Loader download verified against the GitHub asset's published SHA-256 (size check when an older release has no digest). `tests/install.test.ts` covers matching, mismatching and truncated downloads.
- [x] **`bun run doctor`** — versions, paths, install, bridge freshness, logs, redacted auth, server health.

### Phase 2 — Player value

- [x] **Race notifications** — registration opens (one per series), your server appears, 10-minute warning.
  - [x] Desktop: PowerShell toast / osascript / notify-send; `ACE_DAILY_PORTAL_NOTIFICATIONS=off` disables.
  - [x] In game: recent events on the bridge, 9 s toasts, "Race notifications" option.
  - [x] Seen ids persisted so restarts and reloads do not repeat warnings.
- [x] **Results, history, standings** — RESULTS view with the player's paginated history, each race's full classification (best lap, points, own row highlighted) and the series standings; REST, CLI and MCP access too.
- [ ] **Richer race data** — populate `splits`, `maxEntries`, `gridRating*`, car where acevo.gg exposes them.
- [ ] **Discovery** — search, pinned series, favorite races, saved filter presets, timezone toggle.
- [x] **Companion UX** — tray icon, optional launch-at-login, update-available prompt.
  - [x] Windows tray icon (open portal, check for updates, quit) with a silent fallback.
  - [x] `startup on|off` / `--startup`: Startup-folder shortcut, LaunchAgent, autostart entry.
  - [x] Update check against GitHub releases: footer badge, companion line, tray toast, `/api/update`.
  - [x] Published releases: the tag workflow ships the exe, the app-loader zip and checksums.
  - [x] Automatic updates: verified download in the background, install when the companion closes,
        previous exe kept as `.bak`, startup fallback after a hard kill.
  - [x] Steam launch option (`cli steam-launch`, `--steam`) and close-with-the-game via a process probe.
  - [x] Settings (`autoUpdate`, `quitWithGame`) in `settings.json`, the tray, the in-game panel and the CLI.
  - [x] Controller navigation in the in-game portal: D-pad/stick move a focus ring over the actions, A confirms, B backs out.
  - [x] Fast register form: prefetched with the race detail and fetched directly from its offcanvas URL; race-server passwords are not displayed.
- [ ] **Join improvements** — investigate joining without leaving a session; otherwise make the "leave first" flow clearer.

### Phase 3 — Support and trust

- [x] **Diagnostics bundle** — one sanitized text file (doctor + game log lines + companion log), written beside the session, never uploaded.
  - [x] `POST /api/diagnostics` returns the text and path; `POST /api/diagnostics/copy` copies the server-generated report.
  - [x] Portal footer **DIAGNOSTICS** for browser and game; the stale-markup banner offers it too.
  - [x] Redaction tests for cookies, tokens, join strings, server addresses, passwords and account paths.
  - [x] `bun run cli diagnostics [--print]`.
- [ ] **Distribution trust** — keep the compatibility matrix current, apply to SignPath Foundation after the first public release; the SmartScreen warning and the OV fallback are documented in [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
  - [x] Verify the App Loader download against GitHub's published SHA-256 before unpacking.
  - [x] Record the installed loader tag + game build (`loader.json`) and show it in doctor/diagnostics.
  - [x] Seed [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md), with expected/tested/reported statuses.
- [ ] **Survive the next game patch** — keep the Loader-version matrix current; make the stale-markup message point at the exact panel that changed.

### Phase 4 — Quality bar ✅

- [x] **UI smoke tests** — happy-dom evaluates the real `portal.js` and `dailyportal.js`: race list render, footer diagnostics copy, stale banner, launcher/key toggle, bridge snapshot reads and notification toasts (`tests/ui.test.ts`).
- [x] **Useful UI coverage** — filters and class chips, detail selection, the car picker and confirmation (no POST before it), withdraw, results/classification/standings/pagination, signed-out prompts, failed-registration and failed-classification retries, and offline/reconnect (`tests/ui.test.ts`).
- [x] **Coverage report** — `bun run coverage` writes lcov and enforces line floors on the decision-heavy modules (`acevo.ts`, `bridge.ts`, `update-apply.ts`, `notifications.ts`, `diagnostics.ts`); CI runs it after `check`.
- [x] **Selector contract test** — selectors live in `ACEVO_SELECTORS`; `tests/selectors.test.ts` checks each against a committed fixture and rejects raw selector literals in `acevo.ts`.
- [x] **Lint/format** — Biome (formatting only, no lint rules) applied once and enforced by `bun run check`; `bun run format` rewrites in place.

### Phase 5 — Open-source launch

- [x] **License** — MIT (`LICENSE`).
- [x] **Community files** — `CONTRIBUTING.md`, `SECURITY.md` (session handling, local server model), bug-report issue template that asks for the diagnostics report.
- [ ] **Screenshots and GIF** — portal in the browser, launcher in game, F7 window, drawer, diagnostics toast.
- [x] **README pass** — one integration path (Track A), current commands, no stub language, install prerequisites.
- [ ] **Pre-public audit** — no `session.json`, `extracted_ui/` or stock assets in history; fixtures anonymous; third-party notices.

### Phase 6 — Platform parity (after launch)

- [x] **No toolchain for users (Linux)** — `DailyPortal-linux-x64` / `-arm64` tarballs, built and published by the release workflow; run, autostart and update without Bun. See [docs/INSTALL-LINUX.md](docs/INSTALL-LINUX.md).
- [x] **1:1 features (Linux)** — self-update (`install.sh` swap), launch at login, presence/quit-with-game, notifications, in-game app install, Steam launch wrapper. No tray icon: there is no dependency-free native tray API, so autostart/Steam/notifications replace it.
- [ ] **macOS** — deferred: AC EVO has no native macOS build, so this is browser/CrossOver-only for now.
- [ ] **Steam Deck sign-in** — hand the sign-in to a phone/desktop without a browser on the Deck (QR or short-lived code landed through the bridge).

---

## Recommended order

1. Parser fixtures + CI (done — keep extending them with each selector).
2. Proton/cross-platform paths (done).
3. Race notifications (done).
4. Results/history/standings (done).
5. Companion UX — tray, startup, update prompt (done).
6. Release workflow (done — tag `v*` publishes the exe, Linux tarballs and the app-loader zip).
7. Track B retirement, diagnostics, stale-markup signal (done).
8. Parser canary + distribution trust (canary and matrix done; SignPath application after launch).
9. UI coverage, coverage ratchet, selector contract, Biome (done).
10. Linux parity and no-Bun installs (done; first artifact on the next tag).
11. Open-source launch (screenshots, history audit; community files are in).
12. macOS — deferred until AC EVO has a macOS path.

## Decisions

- **Track B is retired.** The ACE UI App Loader shows the portal in the menus and the HUD,
  opens faster, and needs no repacking of stock UI. A `.kspkg` override would break on
  every game UI patch for no user-visible gain.
- **License: MIT.** Permissive, matches the modding ecosystem, and keeps reuse simple.
- **Diagnostics stay local.** The companion writes a sanitized file and never uploads it;
  the player decides whether to attach it to an issue.
- **Linux parity is a real commitment**, not a best-effort side path: the packaged companion
  installs, serves, notifies, starts at login and updates itself. macOS is deferred until
  AC EVO has a macOS path; there is no native game to run beside today.
- **Signing route: SignPath Foundation first, OV certificate only if refused.** The hook is
  in the release workflow, but the project must be public and released before applying. SmartScreen
  reputation builds after signing; no certificate guarantees an instant clean download.

## Open decisions

- **Code signing** — SignPath application after the first public release; fall back to an OV
  certificate only if refused and the download numbers justify it.
- **Session storage** — keep plaintext JSON with strict file modes, or add an OS keychain?
- **Results scope** — own history + full field + standings are done; a driver profile page is still open.
- **Update feed** — the check reads this repository's `releases/latest`; the tag workflow creates that release.
- **Session expiry** — can acevo.gg's cookie lifetime be read reliably, or stay reactive?

## Non-goals

- No native main-menu `.kspkg` injection and no repacking of `content.kspkg`.
- No game-binary patching or bundled Kunos assets.
- Keep register/withdraw gated (`ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS`).
- No scraping private entrant lists or ToS-violating automation.
- Do not fork `portal.js` for in-game fixes; it is intentionally shared.
