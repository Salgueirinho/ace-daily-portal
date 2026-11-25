# ACE Daily Portal

The [acevo.gg](https://acevo.gg) daily races inside Assetto Corsa EVO: every upcoming race with its driver count and a countdown, in the main menu and in the car, and registering or withdrawing in one click.

## For players: install in two steps

1. **Download `DailyPortal.exe`** from the releases page and run it. It installs the in-game portal into `Saved Games\ACE`, offers to install the [ACE UI App Loader](https://github.com/dreasgrech/ACEUIAppLoader) release that matches your game version (the free community mod the portal runs in, checked against the release's published SHA-256), and then runs in the background with an icon next to the clock: no terminal, no window. A settings page opens in your browser the first time (App Loader, start with AC EVO, updates). No other downloads, no command line.
2. **Start AC EVO.** Click **DAILY PORTAL** (top right) or press **F7**. You can browse every race straight away. To register, press **SIGN IN WITH STEAM**: a sign-in window opens on your desktop (Alt+Tab), you sign in on Steam's own page, and it closes by itself. In the menus, a controller works too: the D-pad or left stick moves through the portal, **A** confirms and **B** goes back (over the HUD the same buttons drive the car, so the mouse stays in charge there).

Windows may show a **SmartScreen** warning because the exe is not code-signed yet: choose **More info → Run anyway**. The release page publishes `SHA256SUMS.txt` if you want to verify the download (`Get-FileHash .\DailyPortal.exe -Algorithm SHA256`). The signing setup and the current state are in [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).

### Linux (Steam/Proton)

1. Download `DailyPortal-linux-x64.tar.gz` (or `DailyPortal-linux-arm64.tar.gz` on ARM) from the same release, extract it and run `./DailyPortal-linux-x64`. It finds AC EVO's Proton prefix automatically — set `ACE_SAVED_GAMES_DIR` if your library is somewhere unusual — and installs the same in-game app into `Saved Games\ACE`. The `.gz` file on the release is the updater's copy; you only need the tarball for the first install.
2. Start it before the game, or let Steam start it: `./DailyPortal-linux-x64 --steam-launch --write` writes the wrapper and prints the launch-option line. `--startup` adds a freedesktop autostart entry, and `--no-tray` is unnecessary (the tray is Windows-only).
3. The portal is at http://127.0.0.1:41920, and the same **DAILY PORTAL** button / **F7** works in the game. Session, settings and `companion.log` live in `~/.local/share/ACE Daily Portal`.

A packaged Linux build installs its own updates exactly like the Windows exe: verified download, swap on quit, previous binary kept as `.bak`. A source checkout still only checks for updates. There is no tray icon on Linux (there is no dependency-free native tray API), so use the Steam launch option or launch at login. The full walkthrough is in [docs/INSTALL-LINUX.md](docs/INSTALL-LINUX.md).

macOS is **not shipped yet**. AC EVO has no native macOS build; a macOS companion would only serve the browser portal or a CrossOver/Whisky setup.

Once you are booked, the portal warns you in game and on the desktop 10 minutes before the race and when your server opens. Registration openings are announced once per series. **MY RESULTS** keeps your finished races, shows the full classification of any of them, and opens the series standings for that class.

On Windows the companion also puts a tray icon next to the clock: right-click for **Open portal**, **Settings**, **Check for updates**, **Update automatically** (on by default) or **Quit**. To have it start with your PC, switch on **Start when I sign in to my PC** in the settings (or run `DailyPortal.exe --startup`; `--no-startup` undoes it). Newer releases download in the background and install when you close the companion; the footer shows **UPDATE x.y.z READY** while one is waiting. Both switches are also in the in-game settings panel.

Needs Windows 10 or 11, or a Linux desktop (including Steam Deck in Desktop Mode) with Proton. The sign-in window needs one of Edge, Chrome, Brave, Vivaldi, Opera or Firefox. Your acevo.gg session is kept in `%LOCALAPPDATA%\ACE Daily Portal` on Windows and `~/.local/share/ACE Daily Portal` on Linux, and is only ever sent to acevo.gg. To uninstall, run `DailyPortal.exe --steam-launch --remove` if Steam starts it, then delete `%LOCALAPPDATA%\ACE Daily Portal`, `Saved Games\ACE\mods\ACEUIAppLoader.kspkg` and the `mods\uiresources\ACEUIAppLoader\dailyportal` folder.

### Start it with the game (optional)

The companion has to be running before AC EVO loads its UI. You can either leave it to launch at login (above) or let Steam start it with the game:

**Windows.** The settings page offers this: it shows your current launch options and what they would become, and changes nothing until you press **ADD TO STEAM**. Options you already have (another starter, game arguments) stay exactly as they are, behind the companion:

```
"C:\Users\you\AppData\Local\ACE Daily Portal\DailyPortal.exe" --steam-run "C:\Other\Starter.exe" %command%
```

The exe starts the companion and then the rest of the line, unchanged and without a terminal window.

- **Steam has to be closed** while it is saved, because a running Steam writes its own copy back. The page never closes it for you; it notices when you have.
- Adding it copies the exe to `%LOCALAPPDATA%\ACE Daily Portal`, so the download can be deleted. Launch at login uses the same copy, and updates replace it.
- `DailyPortal.exe --steam-launch` shows the line, `--steam-launch --write` adds it and `--steam-launch --remove` restores what you had. A backup of Steam's file is kept beside it (`localconfig.vdf.dailyportal.bak`).
- **Before deleting that folder, remove the line** (**REMOVE FROM STEAM**): Steam cannot start the game through an exe that is gone.

**Linux/Proton.** `./DailyPortal-linux-x64 --steam-launch --write` creates the wrapper and prints the line to paste:

```
'/home/you/.local/share/ACE Daily Portal/steam-launch.sh' %command%
```

Steam replaces `%command%` with the game's own launch command. The companion starts quietly in the background, and closes again when AC EVO does — that last part is the **Close companion with the game** switch, on by default. Launch options live on this PC only: they are not synced and are lost if you reinstall the game. If you use launch-at-login instead, the Steam line is unnecessary; when both are set, the second copy simply hands over to the one already running.

**How sign-in works.** acevo.gg keeps its session in an HttpOnly cookie that no web page can read, so the companion opens its own sign-in window: your browser, started with a fresh throwaway profile and a remote-control port on 127.0.0.1 only. When acevo.gg shows you signed in, the companion reads that window's acevo.gg cookies (DevTools protocol for Chromium browsers, WebDriver BiDi for Firefox), checks them with acevo.gg, closes the window and deletes its profile. Your everyday browser profile is never touched and your Steam password never passes through the portal. Pasting the session by hand (http://127.0.0.1:41920/login) remains as a fallback.

**What acevo.gg shares.** Races, tracks, conditions and driver counts are public; the portal reads them without an account. acevo.gg does not publish who is registered for an upcoming race (only a count), so the portal shows the count.

## Code signing

The release workflow has a [SignPath Foundation](https://signpath.org/) hook for free open-source Authenticode signing. It is **not enabled yet**: until a certificate is approved and the repository variable `SIGNPATH_ENABLED` is set, `DailyPortal.exe` is unsigned and SmartScreen shows the warning above. The exact setup, verification and alternatives are in [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).

**Code signing policy (when enabled).** Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). Committers, reviewers and approvers are the repository owner ([Salgueirinho](https://github.com/Salgueirinho)); every release is built from this repository by the tagged GitHub Actions workflow and needs manual approval before signing. Privacy: the companion talks to acevo.gg (races, results, sign-in), GitHub (release and App Loader metadata) and opens your browser for Steam sign-in; it has no analytics and uploads nothing. Diagnostics stay local. Uninstall by removing the `dailyportal` folder and the App Loader marker/mod as described above.

---

## For developers

One integration path: the **ACE UI App Loader**. It loads the portal on every UI page
(menus and HUD), so the in-game app is plain HTML/CSS/JS in `Saved Games\ACE\mods\uiresources\ACEUIAppLoader\dailyportal`
plus an empty video-preset marker. There is no `.kspkg` repacking, no patched stock UI and
nothing to rebuild when AC EVO ships a new menu.

> **Status:** The companion server, the portal UI (browser and in-game), the ACE UI App Loader app with its file bridge to the server, browser-based acevo.gg sign-in, an MCP interface, a CLI, real `acevo.gg` auth/race/registration integration, and a local diagnostics bundle are in place.

---

## Architecture

```
        ┌─────────────────────────────────────────────┐
        │              MCP clients / CLI              │
        └───────────────────┬─────────────────────────┘
                            │ MCP / stdin
        ┌───────────────────▼─────────────────────────┐
        │                                             │
┌───────▼──────────────┐        ┌─────────────────────▼───┐
│   Assetto Corsa EVO  │        │  ACE Daily Portal server│
│ ┌─────────────────┐  │        │  http://127.0.0.1:41920 │
│ │ ACE UI App      │  │        └───────────┬─────────────┘
│ │ Loader (HUD)    │  │                    │ HTTP + CORS
│ └────────┬────────┘  │                    │
│ ┌────────▼────────┐  │        ┌───────────▼──────────┐
│ │ DailyPortal app │  │        │   acevo.gg (SimGrid) │
│ │ (uiresources)   │  │        │  Steam OpenID + API  │
│ └─────────────────┘  │        └──────────────────────┘
└──────────────────────┘
```

- **No game files are modified.** The portal is an app folder inside the ACE UI App Loader's mod directory; the loader injects it into the game's UI pages.
- **No copyrighted Kunos assets are committed or extracted.**

---

## Project Layout

```
ace-daily-portal/
├── src/                        # Our code
│   ├── cli.ts                  # Unified CLI entrypoint
│   ├── server/                 # Bun + TypeScript companion backend
│   │   ├── main.ts             # Entry point of DailyPortal.exe / `bun run start`
│   │   ├── index.ts            # HTTP server with CORS + static UI serving
│   │   ├── api.ts              # Race list / results / register / withdraw / join handlers
│   │   ├── acevo.ts            # acevo.gg pages: races, results, servers, registration
│   │   ├── auth.ts             # Stored acevo.gg session
│   │   ├── steam-login.ts      # One-click Steam sign-in
│   │   ├── bridge.ts           # File bridge to the in-game app
│   │   ├── install.ts          # Installs the app and the ACE UI App Loader
│   │   ├── mcp.ts              # MCP server (tools + resources)
│   │   ├── diagnostics.ts      # Sanitized support bundle (local only)
│   │   ├── discovery.ts        # AC EVO path discovery helpers
│   │   ├── settings.ts         # settings.json (autoUpdate, quitWithGame)
│   │   ├── update-check.ts     # GitHub release lookup
│   │   ├── update-apply.ts     # Verified download + install on quit
│   │   ├── presence.ts         # "Is AC EVO still running?" (close with the game)
│   │   ├── launch-options.ts   # Steam launch-option strings
│   │   ├── types.ts            # Shared TypeScript types
│   │   └── data/session.json   # acevo.gg session (dev checkouts; gitignored)
│   ├── ui/
│   │   ├── app/                # Shared portal UI (browser + in-game)
│   │   │   ├── portal.js       # Renders the whole portal into any element
│   │   │   ├── portal.css      # Gameface-safe styles (flexbox only, rem units)
│   │   │   ├── index.html      # Browser shell
│   │   │   └── login.html      # acevo.gg sign-in page (/login)
│   │   └── ingame/             # ACE UI App Loader adapter
│   │       ├── app.json        # Loader manifest (loads on every page)
│   │       ├── dailyportal.js  # Launcher + overlay, F7 hotkey, server joining
│   │       ├── dailyportal.css
│   │       └── preview.html    # Browser preview with a stubbed loader: /ingame/
│   └── scripts/                # Build & dev runners
│       ├── dev.ts              # Starts the server, checks the vendor submodule
│       ├── build-app-loader.ts # Packages the ACE UI App Loader app
│       ├── build-binaries.ts   # Windows/Linux/macOS release binaries
│       ├── discover-ace.ts     # Locates AC EVO paths on this PC
│       └── test-mcp.ts         # Quick MCP client smoke test
├── docs/
│   ├── COMPATIBILITY.md        # Tested game build ↔ App Loader pairs
│   ├── CODE_SIGNING.md         # SignPath/OV routes and the current status
│   └── INSTALL-LINUX.md        # Tarball, autostart and Steam wrapper
├── vendor/                     # Third-party tools, as git submodules
│   └── ACEUIAppLoader/         # github.com/dreasgrech/ACEUIAppLoader
└── dist/                       # Built packages and companions (gitignored)
```

---

## Quick Start

### Requirements

- [Bun](https://bun.sh/) 1.4+
- Git
- To run a packaged companion: nothing else (Bun compiles the runtime in). Builds are
  published for Windows and Linux; macOS is not shipped yet.

### Install dependencies & vendor submodules

```bash
bun install
git submodule update --init   # vendor/ACEUIAppLoader reference (or clone with --recursive)
```

### Run the dev server

```bash
bun run dev
```

Then open http://127.0.0.1:41920 in your browser. You get a countdown to your next booked race, events grouped by series with their schedule, driver counts, live / closing-soon / not-open-yet states, filters by status and car class, a car picker, and a confirmation before withdrawing. Signed in, **RESULTS** adds your finished races, each race's full classification and the season standings.

`bun run start` runs the same setup-and-serve flow as the packaged companion. `bun run build:exe` builds the Windows exe, `bun run build:linux` the Linux x64/arm64 binaries, and `bun run build:binaries <target>` any row of [`src/server/release-assets.ts`](src/server/release-assets.ts). Each is a single file with the Bun runtime, the UI and the in-game app embedded, written to `dist/`. `bun run build:macos` exists for a future macOS artifact but is not part of a release. Race data always comes from acevo.gg: the public pages without a session, the signed-in ones with it.

The in-game version can be previewed in a browser at http://127.0.0.1:41920/ingame/ (press F7 to open it).

### Test endpoints

```bash
curl http://127.0.0.1:41920/health
curl http://127.0.0.1:41920/api/daily-races
curl "http://127.0.0.1:41920/api/results?page=1"                       # needs a sign-in
curl "http://127.0.0.1:41920/api/results/race?event=<event>&race=<race>&class=<class>"
curl "http://127.0.0.1:41920/api/results/standings?event=<event>&class=<class>"
curl http://127.0.0.1:41920/api/update                                    # null when unknown (offline, no release)
curl http://127.0.0.1:41920/api/settings                                  # autoUpdate / quitWithGame
curl -X POST http://127.0.0.1:41920/api/settings -d '{"autoUpdate":false}'
curl -X POST http://127.0.0.1:41920/api/watch                             # close with the game this session
curl -X POST http://127.0.0.1:41920/api/diagnostics                       # sanitized support text + file path
curl -X POST http://127.0.0.1:41920/api/diagnostics/copy                  # copy it to this PC's clipboard
curl -X POST http://127.0.0.1:41920/api/daily-races/acevo-<event>-<race>/register   # needs a sign-in
curl -X POST http://127.0.0.1:41920/api/daily-races/acevo-<event>-<race>/withdraw
```

---

## CLI

A unified command-line interface is available via `bun run cli`:

```bash
bun run cli server                      # Start the companion server
bun run cli dev                         # Start dev mode
bun run cli discover                    # Find AC EVO paths on this PC
bun run cli install                     # Install/update the in-game app
bun run cli uninstall --yes             # Remove the in-game app (keeps the loader)
bun run cli doctor                      # Diagnose paths, install, bridge and auth
bun run cli startup [on|off]            # Launch the companion when you log in
bun run cli update                      # Check GitHub for a newer companion
bun run cli auto-update [on|off]        # Install updates automatically (default on)
bun run cli steam-launch [--write|--remove]  # Show, add or remove the Steam launch option
bun run cli diagnostics [--print]       # Save a sanitized support bundle
bun run cli build app-loader            # Package the ACE UI App Loader app
bun run cli races list                  # List upcoming daily races
bun run cli races get <id>              # Get a specific race
bun run cli races register <id>         # Register for a race
bun run cli races withdraw <id>         # Withdraw from a race
bun run cli results list [page]         # Your finished races
bun run cli results race <event> <race> <class>  # A race's classification
bun run cli results standings <event> <class> [page]  # Season standings
bun run cli auth status                 # Check acevo.gg auth status
bun run cli mcp                         # Print MCP endpoint info
```

---

## Releasing

The tag is the version. Nothing has to be committed first: the repository stays on `0.0.0`, and
the release workflow stamps the tag's version into the builds. There are two ways to start it.

**From the Releases page.** **Releases → Draft a new release**, choose a new tag such as `v0.2.0`
on `main`, write the notes and press **Publish release**. Publishing creates the tag, which starts
the workflow; it adds the files to that release some minutes later and keeps your title and notes.
Until then the release is public without its files, and it stays that way if the build fails (fix
it and re-run the workflow). Saving a draft builds nothing.

**From the Actions page (files first).** **Actions → Release → Run workflow**, enter `v0.2.0`, keep
**draft** on. It builds everything and creates a **draft** release with all files; review it and
press **Publish release**. Publishing starts the workflow once more, which sees that the files are
there and stops. A re-run before that replaces the files and keeps the title and notes.

Pushing a tag (`git push origin v0.2.0`) works too and publishes without a review step.

Empty notes are filled from the `## [0.2.0]` section in `CHANGELOG.md` if there is one, otherwise
from GitHub's generated notes. The workflow refuses a tag that is not three numbers
(`v0.2.0` or `0.2.0`), is older than a published release, or points at another commit than the one
being built. If SignPath is enabled, the Windows job waits for signing approval first.

To build a release version locally (to rehearse an update, say), run
`bun run release:stamp v0.2.0`, build, and undo it with
`git checkout package.json src/ui/ingame/app.json`.

The in-game app zip's contents merge into `Saved Games\ACE`, exactly like the loader's own
releases. Verify a download with `Get-FileHash .\DailyPortal.exe -Algorithm SHA256` (or
`sha256sum`).

A published release is also what makes the update prompt appear: `/api/update` reads this
repository's newest release. A build from source (`0.0.0`) is never offered one.

---

## MCP Server

The companion server exposes an **MCP server** at:

```
http://127.0.0.1:41920/mcp
```

It uses the **Streamable HTTP** transport (GET for SSE, POST for messages, DELETE to close a session). Each client gets its own MCP session, so an editor plugin, an agent and the CLI can be connected at the same time.

### Tools

- `list_daily_races` — List upcoming races
- `get_daily_race` — Get a race by ID
- `get_registration_form` — List the cars for a race and the selected one
- `list_my_results` — Your finished races (needs a sign-in)
- `get_race_classification` — A finished race's full classification
- `get_series_standings` — A series' season standings for one class
- `register_for_race` — Register for a race (optionally specify `carId`)
- `withdraw_from_race` — Withdraw from a race
- `check_auth_status` — Check SimGrid auth status
- `discover_ace_paths` — Find AC EVO install/save paths
- `build_app_loader_package` — Build the HUD app package

### Resources

- `daily-races://upcoming` — Upcoming races as JSON
- `auth://status` — Auth status as JSON

### Agent safety

Register/withdraw tools are **blocked by default** to prevent accidental mutations. Enable them by setting the environment variable before starting the server:

```bash
ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS=true bun run server
```

Then call the tool with `confirm: true`.

### Test the MCP server

```bash
bun run server &
bun run src/scripts/test-mcp.ts
```

---

## Notifications

The companion checks the race list every 15 seconds and announces state changes, never the same state on every refresh:

- **Your server is open** — a registered race's server just appeared.
- **Race starts soon** — 10 minutes before a registered race.
- **Registration open** — a race's registration just opened (at most one per series).

Delivery:

- **Desktop** — a Windows toast via PowerShell, `osascript` on macOS, or `notify-send` on Linux. Disable with `ACE_DAILY_PORTAL_NOTIFICATIONS=off`.
- **In game** — `bridge.json` carries recent events; the portal shows a 9-second toast. The app's options include a **Race notifications** switch.
- Seen event ids are persisted, so restarts and page reloads do not repeat a warning.

---

## Companion app

The thing players keep running (`DailyPortal.exe` or `bun run start`) also handles the desktop side of the portal:

- **Tray icon (Windows)** — right-click for *Open portal*, *Check for updates*, *Update automatically* and *Quit*. If PowerShell/WinForms is missing, the companion just runs without it. `--no-tray` turns it off.
- **Launch at login** — `DailyPortal.exe --startup` (or `bun run cli startup on`) writes a minimized Startup-folder shortcut; Linux writes a freedesktop autostart `.desktop` entry that runs the packaged binary in the background. `--no-startup` removes it, as does the CLI's `startup off`.
- **Automatic updates** — on by default (`bun run cli auto-update on|off`). A newer release is downloaded in the background and checked against the release's `SHA256SUMS.txt`, then installed by `install.cmd` on Windows or `install.sh` on Linux when the companion closes; the previous binary is kept as `<binary>.bak`. If the companion is force-killed before that script runs, the staged binary installs on the next start. Only a packaged binary can replace itself: a source checkout still checks, and only shows the release. macOS is not shipped yet.
- **Close with the game** — started by the Steam launch option, the companion watches for AC EVO's process and exits with it (no relaunch). It only does so after it has seen the game at least once, so a companion launched at login is never mistaken for one whose game just quit.
- **Update check** — one GitHub releases lookup per session (`/api/update`, cached 6 h). A newer tag shows in the portal footer and on the companion's first screen; the tray's *Check for updates* forces a fresh check and toasts the result. Offline, rate-limited or release-less repositories simply show nothing. `ACE_DAILY_PORTAL_UPDATE_CHECK=off` disables the lookup and the download.

Both switches live in `settings.json` next to the session, are editable from the tray, the in-game settings panel (`bun run cli auto-update` prints them) and the first run, and can be forced with environment variables.

Startup entries point at where the app lived when they were created, so re-run `startup on` after moving the exe or the checkout.

---

## In-game integration

### Install it yourself (source checkout)

1. Install the [ACE UI App Loader](https://github.com/dreasgrech/ACEUIAppLoader/releases/latest) release that matches your game build (the zip **without** `-alternate`): merge its `mods` folder into `%USERPROFILE%\Saved Games\ACE`.

2. Build and install DailyPortal:

   ```bash
   bun run build:app-loader --install
   ```

   This writes `Saved Games\ACE\mods\uiresources\ACEUIAppLoader\dailyportal\` and the **empty** marker `Saved Games\ACE\Video\ACEUIAppLoader-dailyportal.settingspreset` (the loader finds apps through the game's video-preset list). Without `--install`, the same layout is built into `dist/ACEUIAppLoader/` for you to merge by hand. On Proton the save folder is `.../compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE`.

3. Start the companion server (`bun run server`) and leave it running.

4. Launch AC EVO. A **DAILY PORTAL** launcher sits in a corner of the screen (with a countdown once you are booked); click it or press **F7** to open the portal. In the car, the App Loader's drawer (mouse to the right screen edge) switches the app on and off, and its options set the key, the launcher corner and whether the launcher shows while driving.

The app loads on every UI page (`"pages": ["*"]` in `app.json`), so the same launcher is available in the main menu, the multiplayer screen and the HUD. There is no separate main-menu mod: the App Loader is the integration.

**How the in-game app reaches the server: a file bridge.** A page in AC EVO has no network access. Measured in game 0.9.1: WebSockets are not implemented, and every `XMLHttpRequest`, including `http://127.0.0.1`, goes to the game's resource handler, which only serves local files (and refuses query strings). What does work is reading a loose file in the app's own folder, and writing to the game's UI storage, which the engine saves to `Saved Games\ACE\ui_storage.uistorage` immediately. So:

- **server → game:** the companion server keeps `bridge.json` in the app folder up to date: a heartbeat every 3 s, a snapshot of the race list and sign-in state (so the portal opens instantly, without a round trip), and the answers to recent requests;
- **game → server:** the portal puts requests under the storage key `dailyportal.outbox`; the server watches the storage file (read-only) and answers through `bridge.json`.

A register/withdraw makes the round trip in well under a second. If the server is not running, the portal says so and picks it up again as soon as `bridge.json` is fresh. `src/server/bridge.ts` has the details; `/ingame/` previews the same transport in a browser.

**Troubleshooting.** Search the newest file in `Saved Games\ACE\Logs` for `[DailyPortal]`: it logs the page it loaded on and every change in the server connection. No `ACEUIAppLoader` lines at all means the loader itself did not load (see its README). When acevo.gg changes its markup, the portal shows **ACEVO.GG CHANGED** instead of an empty list, and its **DIAGNOSTICS** button copies a report to paste into an issue. `bun run doctor --live` checks the parser against the live page without needing the game. Known-good game/loader pairs are in [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

> **Other UI mods.** The App Loader overrides the stock `hud.html` and `cohtml.js`. A mod that also patches `hud.html` (for example VitaCorsa) competes with it for that file, and only one copy wins. The loader still gets in through `cohtml.js` if it loses `hud.html`, but if it wins, the other mod's in-car scripts may stop loading. Removing `mods\ACEUIAppLoader.kspkg` undoes it.

---

## Diagnostics

Footer **DIAGNOSTICS** (browser and game) builds a single sanitized text file with the doctor
report, the newest `[DailyPortal]` log lines and `companion.log`, then copies it (or shows
where it was saved). It is written next to the session:

- Windows: `%LOCALAPPDATA%\ACE Daily Portal\diagnostics\`
- Source checkout: `src/server/data/diagnostics/`

Cookies, tokens, join strings, server addresses, passwords, e-mail addresses and user names
in file paths are redacted before the file is written. Nothing is uploaded; attach the file to a
[GitHub issue](https://github.com/Salgueirinho/ace-daily-portal/issues) yourself.
The same report is available as `bun run cli diagnostics [--print]` and
`POST /api/diagnostics`.

---

## Auth & API Notes

`acevo.gg` is powered by SimGrid and uses Steam OpenID for login. There is no published public API, so the companion server proxies the website using your browser session cookies.

### Signing in

Press **CONNECT ACEVO.GG** (or REGISTER on any race) and then **SIGN IN WITH STEAM**: the companion opens the throwaway sign-in window described above (`src/server/steam-login.ts`), and the portal, in game too, picks up the session on its own. The fallback, "Sign in another way", is a page (http://127.0.0.1:41920/login) where you paste the `daily-races` request copied with *Copy as cURL* (or just its `Cookie` value). Either way the server checks the session with acevo.gg before keeping it. When acevo.gg ends the session, the portal shows **SIGN-IN EXPIRED** and carries on with the public data.

Race data is cached: the list is served instantly and refreshed in the background every 30 s at most (2 min while only the in-game heartbeat is asking), and register/withdraw update it at once. Results are cached far longer (2 min for your history, 5–10 min for classifications and standings) because finished races do not change.

Requests that change anything are refused when they come from another website's origin, so a page open in your browser cannot act on your acevo.gg account through the local server.

### Manual cookie capture

From the command line, with the same formats (raw cookies, a `Cookie:` line or a cURL command):

   ```bash
   bun run cli auth cookies "_dino_session=...; remember_user_token=...; tz=..."
   ```

   Or POST it:

   ```bash
   curl -X POST http://127.0.0.1:41920/auth/cookies \
     -H "Content-Type: text/plain" \
     -d "_dino_session=...; remember_user_token=...; tz=..."
   ```

The server now uses those cookies to fetch real races and register you.

### In-game sign-in

There is no in-game WebView. **SIGN IN WITH STEAM** asks the companion to open the throwaway browser window described above; the in-game portal picks up the stored session through the file bridge on its next refresh. A supported desktop browser is required even when playing, because the fallback `/login` page also runs in the browser.

### Limitations

- The HTML parsing is fragile and may break if `acevo.gg` updates its layout. The parsers are covered by fixtures in `tests/fixtures/` and detect stale markup at runtime (**ACEVO.GG CHANGED** plus the diagnostics button) instead of silently showing an empty list.
- Be aware that scraping SimGrid endpoints may violate their Terms of Service. The safest design is to keep the user inside their normal browser login flow.

---

## Debugging

Run the checks (typecheck, formatting and the parser/bridge tests; also run in CI):

```bash
bun run check
bun run coverage    # lcov report + the line-coverage ratchet on the decision-heavy modules
bun run format      # Biome formats src/ and tests/
```

`bun run doctor` prints the detected save folder, install state, game build, bridge freshness, auth state (never cookies), and whether the companion server is running. Add `--live` to fetch the public acevo.gg pages once and confirm the parser still matches them. `bun run cli diagnostics` saves the same information plus the recent `[DailyPortal]` log lines as one redacted file; the in-game and browser footers have the same button.

AC EVO's embedded Chromium logs can be found in:

- Windows: `%USERPROFILE%\Saved Games\ACE\Logs`
- Linux/Proton: `~/.steam/steam/steamapps/compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE/Logs`

Environment overrides:

- `ACE_SAVED_GAMES_DIR` — AC EVO save folder (detected, including Proton prefixes; set it to override)
- `ACE_DAILY_PORTAL_DATA` — where `session.json` and `settings.json` live (use for tests or a portable install)
- `ACE_DAILY_PORTAL_NOTIFICATIONS` — set to `off` to disable desktop notifications
- `ACE_DAILY_PORTAL_UPDATE_CHECK` — set to `off` to skip the GitHub update check (and downloads)
- `ACE_DAILY_PORTAL_AUTO_UPDATE` — `on`/`off` overrides the saved automatic-update setting
- `ACE_DAILY_PORTAL_QUIT_WITH_GAME` — `on`/`off` overrides "close with the game"
- `ACE_DAILY_PORTAL_TRAY` — `on`/`off` forces the tray icon (the packaged exe has it on by default)
- `ACE_DAILY_PORTAL_PORT` — run on another port when 41920 is taken (e.g. alongside the installed app)
- `DP_SIGNIN_DEBUG` — log the sign-in window's page transitions

---

## License

MIT. This project is an unofficial fan prototype and is not affiliated with Kunos Simulazioni, SimGrid, or acevo.gg.

No copyrighted game assets are included in this repository.

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and review rules, and [SECURITY.md](SECURITY.md) for how to report a vulnerability.
