# Changelog

All notable changes to ACE Daily Portal are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow semver.

The release tag sets the version. A section here is optional: when one matches the tag and the
release has no notes of its own, it becomes the release body.

## [Unreleased]

### Changed

- Releases need no commit: the tag sets the version in the builds, and notes written on GitHub's
  Releases page are kept. Publishing a reviewed draft no longer builds its files a second time.
- A build from source reports `0.0.0 (development build)`, is never offered an update and never
  replaces itself.

## [0.1.0] - 2026-11-25

The first release. Earlier version numbers were development builds; their notes are under
**Development history** below.

### Added

- **acevo.gg daily races, in the browser and inside AC EVO**: upcoming races by time or series,
  sign-in, registering with a car choice, withdrawing, and joining your server from the menus.
- **Results**: your race history, full classifications and season standings.
- **Race notifications** on the desktop and in game: registration opened, your server is up, and
  a 10-minute warning.
- **In-game app** for the ACE UI App Loader (F7), with controller navigation in the menus.
- **Windows: one exe, no terminal.** `DailyPortal.exe` runs in the background with a tray icon.
  Its settings page installs the in-game app and the App Loader, and covers start with AC EVO,
  start with Windows, close with the game and automatic updates.
- **Start with AC EVO** through Steam's launch options. Options you already have (another
  starter, game arguments) are kept, and removing it puts them back.
- **Linux x64 and arm64** builds for AC EVO under Proton.
- **Automatic updates**, checked against the release's `SHA256SUMS.txt` and installed on quit.
- **Diagnostics report** for bug reports: local only, with cookies, join strings, server
  addresses and account paths removed.

### Upgrading from a development build

A build numbered 0.3.0 to 0.9.0 counts as newer than this release, so it neither updates to it
nor is replaced by it. On Windows, quit the companion and copy the new `DailyPortal.exe` over
the one in `%LOCALAPPDATA%\ACE Daily Portal`, if there is one.

## Development history

Notes from before the first release, under the version numbers used at the time.

### [0.9.0] - 2026-11-25

#### Added

- **An app icon**: the portal's red bars on the exe, in the tray and in the browser tab.
- **A settings page** (`/setup`, also in the tray menu): installs the in-game app and the App
  Loader, adds or removes the Steam launch option, starts with Windows, closes with the game,
  automatic updates, and quit. It replaces the questions the console used to ask and only
  answers the page itself, not other programs or websites.
- **Start with AC EVO from setup.** The exe offers to add itself to Steam's launch options and
  keeps whatever is already there (another starter, game arguments). It shows the change first,
  never runs while Steam is open, changes only that one value, keeps a backup, and
  `--steam-launch --remove` restores the previous text. No Bun or command line needed.
- **A fixed place for the exe.** Steam and launch at login start the copy in
  `%LOCALAPPDATA%\ACE Daily Portal`, so the download can be moved or deleted.
- **Prebuilt Linux companion** (`DailyPortal-linux-x64` / `-arm64`, no Bun needed): the same
  single-file setup, Proton save-folder detection, in-game app install, portal, bridge,
  notifications, autostart entry and 1:1 self-update as Windows. The tarball is the
  first-install package; updates download the smaller gzipped binary. `--steam-launch
  --write` prints the Steam launch option and writes the wrapper; `--version` reports the
  build. See [docs/INSTALL-LINUX.md](docs/INSTALL-LINUX.md). macOS is not shipped: AC EVO
  has no native macOS build.
- **Platform-aware self-update**: release assets are named in `src/server/release-assets.ts`,
  shared by the build script, the release workflow and the updater. Linux/macOS use
  `install.sh` (wait for the PID, swap, keep `.bak`, relaunch) instead of the batch script.
- **Windows PE metadata** on the exe (product name, publisher, version, description,
  copyright) because the release builds it on Windows; the Task Manager entry is no longer
  just "Bun".
- **Signing hook** for [SignPath Foundation](https://signpath.org/) in the release workflow:
  upload unsigned exe → sign → verify `Get-AuthenticodeSignature` → checksums. Off until
  `SIGNPATH_ENABLED` and the SignPath variables/secrets exist; see
  [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
- **Diagnostics** for bug reports: `POST /api/diagnostics` and `/api/diagnostics/copy`, `bun run cli
  diagnostics [--print]`, and a **DIAGNOSTICS** button in the portal footer (browser and game).
  It writes one sanitized text file (doctor report + `[DailyPortal]` log lines + `companion.log`)
  under `diagnostics/` beside the session and copies it on request. Cookies, tokens, join strings,
  server addresses, passwords and account paths are redacted; nothing is uploaded.
- **Stale-markup detection.** When acevo.gg keeps its event links/race rows but changes the markup
  the portal reads, the API reports `stale: true` and the portal shows **ACEVO.GG CHANGED** with a
  diagnostics button instead of an empty race list. Cached data still renders.
- `bun run doctor --live` checks the parser against the live public pages (two anonymous
  GETs) and reports event/row counts or the exact stale-markup error. Plain `doctor` stays
  offline and read-only.
- The installed ACE UI App Loader release (tag, game build, checksum kind, date) is recorded
  in `loader.json` and shown by `doctor`/diagnostics, so a support report carries the pair.
  `docs/COMPATIBILITY.md` starts the game-build ↔ loader matrix from it.
- `LICENSE` (MIT).
- **Deeper UI tests** (`tests/ui.test.ts`): filters and class chips, detail selection, the car
  picker and its confirmation (nothing is posted before it), withdraw, results/classification/
  standings with pagination, signed-out prompts, retry states and offline/reconnect.
- **Controller navigation** in the in-game menus: the D-pad or left stick moves a focus ring
  over the available actions, **A** confirms and **B** backs out, including in the car picker.
  It is off over the HUD (the same pad drives the car there); mouse and keyboard are unchanged.
- **A faster car picker**: the register form is prefetched when a race's detail is shown, and
  the companion fetches the offcanvas form directly instead of re-reading the event page
  (about 400 ms instead of several seconds here).
- **Selector contract** (`tests/selectors.test.ts`): `ACEVO_SELECTORS` is the single list of
  selectors `acevo.ts` uses, and each one must still match a committed fixture. Synthetic
  fixtures (register form, practice lobbies, race server, signed-in rows) carry fake ids.
- **Coverage ratchet** (`bun run coverage`): line-coverage floors for `acevo.ts`, `bridge.ts`,
  `diagnostics.ts`, `notifications.ts` and `update-apply.ts`, run in CI. It is not a
  project-wide percentage.

#### Fixed

- **Windows updates install reliably.** The swap script did not wait for the companion to close
  when Git's tools were on `PATH` (and never really slept, because `timeout` needs a console
  input), and did nothing at all when a path contained an accent or `&` (`C:\Users\Gonçalo`).
  Closing the console window now installs a waiting update too; before, only Ctrl+C and the
  tray's *Quit* did.
- A staged update older than the running build is discarded instead of being installed as a
  downgrade, turning automatic updates off also holds back one that is already downloaded, and
  the restart after a force-kill opens a window again instead of running invisibly.
- **The companion window no longer disappears** when the tray icon starts or a toast is shown
  (`powershell -WindowStyle Hidden` hides the console it shares).
- **Close with the game** works for the default Steam folder: the process probe compared
  forward slashes with backslashes and never matched. The probe also no longer blocks the
  server and the in-game bridge for about a second every ten seconds.
- The App Loader zip is unpacked by the companion itself. It relied on `tar`, which cannot read
  a zip with GNU tar (Linux, Git Bash).
- A port that is already in use gives a readable message instead of a stack trace and a window
  that closes at once.
- When every event page fails to load, the portal keeps the last race list instead of showing
  an empty one.
- Diagnostics: user names are redacted in every path style (`C:/Users/`, JSON-escaped, any
  case), two reports at once no longer swallow the console output for good, and the copied text
  keeps its characters on Windows.
- Race notifications use the portal's 24-hour clock, and a sign-in browser that cannot start no
  longer blocks later sign-ins.
- Development on Windows: `.gitattributes` keeps LF line endings, `bun run check` and
  `bun run coverage` pass, and CI also runs on Windows.

#### Changed

- **No terminal window on Windows.** `DailyPortal.exe` runs in the background with a tray icon.
  Starting it again opens the portal; problems show a message box, and everything it prints goes
  to `companion.log`. Linux and source checkouts keep the terminal.
- **The Steam launch option has no `cmd` window either**: `"DailyPortal.exe" --steam-run <your
  options>` starts the companion and then your line unchanged, and needs no shell, so every
  existing option can be kept. Earlier lines are recognised and offered an update.
- **Quit** in the tray quits; a waiting update installs without starting the companion again.
- Releases can be started from the GitHub UI (**Actions → Release → Run workflow**,
  `tag` + `draft` inputs). The default is a **draft** release: the workflow builds the
  companions, checks `SHA256SUMS.txt`, creates the draft, and leaves publishing to the
  Releases page. A tag push still publishes immediately, and the workflow refuses a
  dispatch whose tag points at a different commit.
- Automatic updates are no longer Windows-only: a packaged Linux build stages the release
  for its platform and swaps it in on quit. The `update.json` state, `SHA256SUMS.txt`
  verification and `.bak` recovery are unchanged.
- `DailyPortal.exe --steam-launch`, `./DailyPortal-linux-x64 --steam-launch --write`,
  `--version` and `--help` work without a Bun install; `cli steam-launch` remains for source
  checkouts. `--login` now writes `companion.log` like `--steam` does.
- `--no-startup` now removes the launch-at-login entry and exits, so it works while the
  companion is already running; `--startup` still adds it on the next start.
- The data folder is platform-correct: `%LOCALAPPDATA%\ACE Daily Portal` on Windows,
  `~/.local/share/ACE Daily Portal` (or `$XDG_DATA_HOME`) on Linux, and
  `~/Library/Application Support/ACE Daily Portal` on macOS.
- ACE UI App Loader downloads are verified against the release asset's published SHA-256
  (with a size check when an older release has no digest) before anything is unpacked.
- The README documents a single in-game integration (ACE UI App Loader) and describes diagnostics,
  the stale-markup state and the current project layout.
- **Biome** formats `src/` and `tests/` TypeScript and orders imports (no lint rules);
  `bun run format` rewrites, `bun run check` now fails on unformatted files.
- Race-server passwords are no longer shown in the portal: the join string still carries the
  password to AC EVO, but it is never rendered or repeated in a toast.
- **WITHDRAW** is hidden once the grid locks (30 seconds before the start, when acevo.gg closes
  registration). A withdrawal attempted in the few seconds after registering retries once; if
  acevo.gg still has not enabled it, the message distinguishes "try again in a moment" from
  "the grid is locked" instead of the old "No withdrawal endpoint found". The in-flight button
  now reads **PROCESSING**.
- The parser selectors moved into `ACEVO_SELECTORS`; behaviour is unchanged.

#### Removed

- **Track B (native `.kspkg` main-menu injection)**: `src/scripts/build-kspkg.ts`, the
  `build:kspkg` script, `bun run cli build kspkg`, the MCP `build_kspkg` tool and the
  `vendor/ACEvo.Package` / `vendor/ace-kspkg` submodules. The App Loader already shows the portal
  in the menus and the HUD without repacking stock UI.

### [0.8.0] - 2026-11-25

#### Added

- Automatic updates, on by default (`bun run cli auto-update on|off`, the tray's *Update
  automatically* and `ACE_DAILY_PORTAL_AUTO_UPDATE`). A newer release is downloaded into
  `update/`, verified against the release's `SHA256SUMS.txt` (GitHub hosts only, 80 MB cap),
  and installed by a small script when the companion closes. The previous exe is kept as
  `<exe>.bak`; after a hard kill the staged exe installs on the next start. The portal footer
  shows **UPDATE x.y.z READY** while one is waiting. Only the packaged Windows exe replaces
  itself; a source checkout and Linux still check and show the release.
- `--steam` / `--quiet`: a non-interactive companion for Steam launch options -- no prompts,
  no "press Enter" window, output also appended to `companion.log`, and an already-running
  companion is told to close with the game instead of starting a second copy.
- `bun run cli steam-launch [--write]`: prints the exact Steam launch option for this PC,
  for Windows (`cmd /c start "" /min ... && %command%`) and Linux/Proton (a generated
  `steam-launch.sh`), and carries a non-default port or save folder into it.
- Close the companion with the game, on by default: a process probe (Windows process paths
  under the game folder, Linux `pgrep` for Proton's prefix) exits the companion when AC EVO
  does, without relaunching. It only quits after seeing the game at least once, after a grace
  period and two consecutive misses; an unavailable probe disables the watch instead of
  guessing. `POST /api/watch` lets a Steam-launched copy hand over to one started at login.
- `settings.json` next to the session, edited from the first run, the tray, the in-game
  settings panel or the CLI: `autoUpdate` and `quitWithGame`, with `GET/POST /api/settings`
  and the `ACE_DAILY_PORTAL_AUTO_UPDATE` / `ACE_DAILY_PORTAL_QUIT_WITH_GAME` overrides.
- Two toggles in the in-game App Loader settings panel. The adapter pushes only the key that
  changed over the bridge, and mirrors the companion's values when the loader exposes a setter.

#### Changed

- The tray menu gained *Update automatically* (checkable) and its *Check for updates* now
  stages the download when automatic updates are on.
- The first screen asks the two settings questions on a first interactive run and mentions
  when an update is downloading automatically.
- `bun run doctor` prints the settings file, both switches, any staged update and whether the
  game process probe is available.

### [0.7.0] - 2026-11-23

#### Added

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

### [0.6.0] - 2026-11-23

#### Added

- RESULTS view with the player's paginated acevo.gg history, month groups, load more, and a
  wins/podiums/best-finish summary.
- Full race classification (position, driver, best lap, points, own row highlighted) and the
  season standings, with the narrow in-game sheet showing one at a time.
- `GET /api/results`, `/api/results/race` and `/api/results/standings`, cached 2/10/5 minutes
  and invalidated on sign-in changes.
- `bun run cli results list|race|standings`, and the MCP tools `list_my_results`,
  `get_race_classification` and `get_series_standings` (12 tools total).

#### Changed

- The in-game file bridge now carries query strings, so paginated results work in game.

### [0.5.0] - 2026-11-23

#### Added

- Race notifications: registration opened (once per series), your server opened, and a
  10-minute warning, delivered as desktop toasts and in-game toasts.
- Test suites with CI (`bun run check`), real public acevo.gg fixtures, and a manifest/version
  drift guard.
- Proton/Linux save-path detection (Steam libraries, Flatpak/Snap prefixes) and graceful
  shutdown.
- GET-only retries with backoff, plus an offline snapshot of the last race list.
- One MCP server/transport per client session, `get_registration_form`, and a doctor command.
- Uninstall command, idempotent repair, cross-platform clipboard.

#### Changed

- The portal was rebuilt around UP NEXT / BY SERIES views with a detail sheet, keyboard
  navigation, and in-menu server joining.

### [0.3.0] - 2026-11-23

#### Added

- First public shape: daily race scraping, acevo.gg sign-in, register/withdraw with car choice,
  the in-game app built for the ACE UI App Loader, and the file bridge between game and server.
