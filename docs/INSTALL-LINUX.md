# Linux install

The Linux companion is a single file, like the Windows exe. It runs natively on the host;
AC EVO itself keeps running through Proton.

## 1. Download and extract

Take `DailyPortal-linux-x64.tar.gz` from the latest release (use
`DailyPortal-linux-arm64.tar.gz` on ARM hardware), then:

```bash
tar -xzf DailyPortal-linux-x64.tar.gz
chmod +x DailyPortal-linux-x64
./DailyPortal-linux-x64
```

The first run installs the in-game app into AC EVO's `Saved Games/ACE` folder, offers the
matching ACE UI App Loader release, asks the two settings questions and starts the
companion at http://127.0.0.1:41920.

The save folder is found through every Steam library's Proton prefix
(`steamapps/compatdata/3058630`) and the Flatpak/Snap Steam locations. If yours is somewhere
else:

```bash
ACE_SAVED_GAMES_DIR="/path/to/Saved Games/ACE" ./DailyPortal-linux-x64
```

## 2. Start it with the game

Either add the Steam launch option:

```bash
./DailyPortal-linux-x64 --steam-launch --write
```

Paste the printed line into **AC EVO → Properties → General → Launch Options**. The wrapper
starts the companion first, then runs Steam's game command; **Close companion with the game**
is on by default.

Or start it at login:

```bash
./DailyPortal-linux-x64 --startup
```

That writes `~/.config/autostart/ace-daily-portal.desktop` (or `$XDG_CONFIG_HOME`). It runs
the packaged binary in the background and logs to `companion.log`. `--no-startup` removes
the entry again.

There is no tray icon on Linux. Use the Steam option, the autostart entry, or start the
binary yourself.

## Paths

| What | Where |
|---|---|
| Session, settings, `companion.log`, staged updates | `$XDG_DATA_HOME/ACE Daily Portal` or `~/.local/share/ACE Daily Portal` |
| In-game app | `<AC EVO save>/mods/uiresources/ACEUIAppLoader/dailyportal` |
| Game logs | `<AC EVO save>/Logs/log-*.txt` — search for `[DailyPortal]` |

## Updates

A packaged Linux build updates itself: the new binary is downloaded, checked against
`SHA256SUMS.txt`, and swapped in by `install.sh` when the companion closes. The previous
build is kept as `<binary>.bak`. Source checkouts only check for updates.

## Steam Deck notes

Run the companion in **Desktop Mode** to sign in with Steam the first time; the sign-in
window needs a desktop browser. In Game Mode the portal still browses and registers, but the
one-click browser hand-off is a separate, still-open problem (see the roadmap). The in-game
portal itself, the file bridge and the loader install are the same as on a desktop Linux
machine.
