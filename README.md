# ACE Daily Portal

The [acevo.gg](https://acevo.gg) daily races inside Assetto Corsa EVO's main menu. See what's coming up, register with the car you want, and join practice and race servers in one click.

![The Daily Races page: upcoming races on the left, the selected race with its track, your car, practice servers and the register button on the right](docs/portal.jpg)

| Main menu | Pitlane |
| :---: | :---: |
| ![Daily Races in the main menu, with the number of races open for registration in the corner](docs/main-menu.jpg) | ![Daily Races in the pitlane menu during a practice session](docs/pitlane.jpg) |
| **In game** | **Pause menu** |
| ![Driving, with a countdown to your next race in the top right corner](docs/driving.jpg) | ![Daily Races in the pause menu](docs/pause-menu.jpg) |

## Install

1. Download `DailyPortal.exe` from the [latest release](https://github.com/Salgueirinho/ace-daily-portal/releases/latest).
2. Run `DailyPortal.exe`. If Steam is open, it shows you a line to paste into AC EVO's launch options, or you can exit Steam and let it add the line itself.
3. Start AC EVO. Pick **Daily Races** in the main menu and sign in with Steam.

During a session, pick **Daily Races** in the pitlane or the Esc menu to check races, register or withdraw. To join a server, go back to the main menu first.

To update, pick **Install version …** from the tray icon's menu, or run a newer `DailyPortal.exe` and pick **Repair / update**. To remove it, run `DailyPortal.exe` again and pick **Uninstall**.

## How it works

`DailyPortal.exe` adds a small mod package to AC EVO and starts alongside the game from Steam. It talks to acevo.gg for you and passes the races to the in-game portal. Your acevo.gg session stays on your PC.

While it runs, its icon sits in the Windows notification area. Right-click it to:

- see whether it is connected to acevo.gg and signed in;
- open the portal in your browser, or the folder with its logs;
- sign out of acevo.gg, which you can also do in the portal;
- check for updates and install a newer version;
- turn **Start with game** off, so it no longer starts with AC EVO. To open it yourself, run `DailyPortal.exe` and pick **Open companion**;
- close the companion without closing the game.

## Privacy

The app has no analytics or telemetry, and nothing is sent to its developer. While it runs, it connects to:

- **acevo.gg**, to load the races and, once you sign in, to act on your account when you register or withdraw. Your session is stored only on your PC, encrypted for your Windows account, and sent only to acevo.gg.
- **cdn.thesimgrid.com**, acevo.gg's image host, to download race pictures.
- **api.github.com** and **github.com**, to check for a newer version and, when you pick **Install version …**, download it with its checksum.

Signing in opens a browser window where you log in on Steam's own page. These services see your IP address, as with any website, and their own privacy policies apply.

## Development

Needs [Bun](https://bun.sh).

```sh
bun install
bun run check          # typecheck, format and tests
bun run server         # companion; open http://127.0.0.1:41920/dev/ to preview the portal
bun run game install   # put the package in the game (game closed)
bun run build:exe      # dist/DailyPortal.exe
```

## License

[MIT](LICENSE)
