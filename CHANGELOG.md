# Changelog

All notable changes to ACE Daily Portal are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow semver.

The release workflow publishes a `v<version>` tag only when this file has a section for that
version, so add one before tagging.

## [Unreleased]

## [0.7.0] - 2026-11-23

### Added

- Windows tray icon for the companion: open the portal, check for updates, quit. It exits with
  the companion and cleans itself up if the companion is force-killed; without PowerShell the
  companion simply runs without it (`--no-tray`, `ACE_DAILY_PORTAL_TRAY=off`).
- Optional launch at login: `bun run cli startup on|off|status`, `DailyPortal.exe --startup`,
  or a macOS LaunchAgent / Linux autostart entry. The Startup shortcut starts minimized and
  never waits on a prompt.
- Update check against this repository's GitHub releases: `GET /api/update`, a footer badge, a
  line on the companion's first screen and a tray check with a toast (6 h cache,
  `ACE_DAILY_PORTAL_UPDATE_CHECK=off`). It stays silent without a release or network.
- `bun run cli update`, and the startup state in `bun run doctor`.

## [0.6.0] - 2026-11-23

### Added

- RESULTS view with the player's paginated acevo.gg history, month groups, load more, and a
  wins/podiums/best-finish summary.
- Full race classification (position, driver, best lap, points, own row highlighted) and the
  season standings, with the narrow in-game sheet showing one at a time.
- `GET /api/results`, `/api/results/race` and `/api/results/standings`, cached 2/10/5 minutes
  and invalidated on sign-in changes.
- `bun run cli results list|race|standings`, and the MCP tools `list_my_results`,
  `get_race_classification` and `get_series_standings` (12 tools total).

### Changed

- The in-game file bridge now carries query strings, so paginated results work in game.

## [0.5.0] - 2026-11-23

### Added

- Race notifications: registration opened (once per series), your server opened, and a
  10-minute warning, delivered as desktop toasts and in-game toasts.
- Test suites with CI (`bun run check`), real public acevo.gg fixtures, and a manifest/version
  drift guard.
- Proton/Linux save-path detection (Steam libraries, Flatpak/Snap prefixes) and graceful
  shutdown.
- GET-only retries with backoff, plus an offline snapshot of the last race list.
- One MCP server/transport per client session, `get_registration_form`, and a doctor command.
- Uninstall command, idempotent repair, cross-platform clipboard.

### Changed

- The portal was rebuilt around UP NEXT / BY SERIES views with a detail sheet, keyboard
  navigation, and in-menu server joining.

## [0.3.0] - 2026-11-23

### Added

- First public shape: daily race scraping, acevo.gg sign-in, register/withdraw with car choice,
  the in-game app built for the ACE UI App Loader, and the file bridge between game and server.
