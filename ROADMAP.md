# Roadmap

Feature map and delivery plan for the ACE Daily Portal. Verified against the code on
2026-11-23. Keep this file honest: move items only when the linked code exists and
`bun run check` passes.

Status: ✅ shipped · ⚠️ partial / placeholder · 🚧 stub · ❌ absent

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
| REST: health, auth, races, results/classification/standings, register-form, register, withdraw, clipboard | ✅ |
| Loopback-only bind; origin allowlist for mutations | ✅ |
| MCP: 12 tools + 2 resources, mutations gated by env + `confirm` | ✅ |
| CLI: server/dev/build/discover/install/uninstall/doctor/races/results/auth/mcp | ✅ |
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

### Packaging and operations (`install.ts`, `build-*.ts`, `main.ts`)

| Feature | State |
|---|---|
| Single-file exe with embedded UI | ✅ |
| Install/update in-game app + required empty video-preset marker | ✅ |
| Detect game build from logs; find/download the matching App Loader | ⚠️ structure-checked; no published checksum |
| Warn about competing UI mods | ✅ |
| App Loader packaging with Gameface CSS pitfall warnings | ✅ |
| AC EVO path discovery (Steam libraries, Flatpak/Snap) | ✅ |
| Native main-menu `.kspkg` injection (Track B) | 🚧 stub |
| MCP `build_kspkg` | 🚧 stub |
| Uninstall/repair command | ✅ uninstall; install is idempotent repair |
| Auto-update + release workflow | ✅ tag → exe + app-loader zip + SHA256SUMS; `/api/update`; verified download + install on quit |
| Tray icon + launch at login (Windows; plist/autostart elsewhere) | ✅ |
| Steam launch option + close with the game (`--steam`, `cli steam-launch`) | ✅ |
| Proton/Linux save-path auto-detection | ✅ |
| Clipboard join outside Windows | ✅ pbcopy / wl-copy / xclip / xsel |

### Developer experience

| Feature | State |
|---|---|
| Typecheck (`bun run typecheck`) | ✅ |
| Parser/bridge/auth/manifest/results/startup/update/release tests (`bun test`) | ✅ 18 suites |
| CI on push/PR | ✅ GitHub Actions |
| Manifest/version drift guard | ✅ `tests/manifest.test.ts` |
| Release workflow + changelog/version guard | ✅ `release.yml`, `release:check` |
| Lint/formatter | ❌ |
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

**Done when:** a parser or manifest regression fails CI. (Met.)

### Phase 1 — Reliability and reach

- [x] **Proton/Linux paths** — detect Steam libraries (incl. Flatpak/Snap) and their `compatdata/3058630` prefixes; `ACE_SAVED_GAMES_DIR` is honored by the server and both build scripts.
- [x] **Network resilience** — GET-only retries with jittered backoff, 429/5xx and `Retry-After`; the last race list is saved for offline starts (6 h).
- [ ] **Session lifecycle (remaining)** — `expiresAt` is still reactive (acevo.gg rejection); no OS credential store.
  - [x] Atomic session write; `0600` where the platform supports it.
  - [x] Offline race cache keyed by a cookie hash (cookies never duplicated), written `0600`.
- [x] **MCP correctness** — one server/transport per session (two-client test), `get_registration_form`; join strings already ride on the race data.
- [x] **Lifecycle hygiene** — SIGINT/SIGTERM stop the bridge and listener.
  - [x] `/dev/outbox` reviewed: origin-gated like other mutations and required by the `/ingame/` preview; kept.
- [x] **Installer hardening** — download retries, zip path-traversal check, uninstall command, repair via idempotent install, cross-platform clipboard.
  - [ ] Loader checksum pinning is blocked on upstream: releases publish no hashes, so only structure is validated.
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
- [ ] **Join improvements** — investigate joining without leaving a session; otherwise make the "leave first" flow clearer.

### Phase 3 — Platform decisions

- [ ] **Track B: finish or officially drop it.** Finishing removes the App Loader dependency but inherits breakage on every game UI patch; Track A already covers menus. Decide explicitly.
- [x] **Release engineering** — GitHub Actions producing the exe, checksums, changelog, pinned loader versions.
  - [x] `release.yml`: tag → check → cross-compiled exe + app-loader zip + `SHA256SUMS.txt` → GitHub release.
  - [x] `CHANGELOG.md` is the release body; `release:check` blocks version/tag/notes drift.
  - [ ] Loader checksum pinning is still blocked upstream (releases publish no hashes); only structure is checked.
- [ ] **MCP expansion** — prompts, richer resources, dry-run mutations.
- [ ] **Diagnostics bundle** — one-click zip of sanitized logs/config for bug reports.
- [ ] **Localization** — only with demand; Gameface rules out `Intl`.

---

## Recommended order

1. Parser fixtures + CI (done — keep extending them with each selector).
2. Proton/cross-platform paths (done).
3. Race notifications (done).
4. Results/history/standings (done).
5. Companion UX — tray, startup, update prompt (done).
6. Release workflow (done — tag `v*` publishes the exe and feeds the update prompt).
7. Richer race data and discovery (search/pins/presets).

## Open decisions

- **Track B** — does removing the App Loader dependency justify patch-by-patch maintenance?
- **Windows-only** — is Linux/Proton a supported target or a best-effort path?
- **Results scope** — done: own history + full field per race + season standings; a driver profile page is still open.
- **Update feed** — the check reads this repository's `releases/latest`; the tag workflow creates that release, so the prompt starts working with the first pushed tag.
- **Session expiry** — can acevo.gg's cookie lifetime be read reliably, or stay reactive?

## Non-goals

- No game-binary patching or bundled Kunos assets.
- Keep register/withdraw gated (`ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS`).
- No scraping private entrant lists or ToS-violating automation.
- Do not fork `portal.js` for in-game fixes; it is intentionally shared.
