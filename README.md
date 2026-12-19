# ACE Daily Portal

The [acevo.gg](https://acevo.gg) daily races inside Assetto Corsa EVO's main menu. See what's coming up, register with the car you want, and join practice and race servers in one click.

## Install

1. Download `DailyPortal.exe` from the [latest release](https://github.com/Salgueirinho/ace-daily-portal/releases/latest).
2. Run `DailyPortal.exe`. If Steam is open, it shows you a line to paste into AC EVO's launch options, or you can exit Steam and let it add the line itself.
3. Start AC EVO. Open **Racing > Daily Racing Portal** and sign in with Steam.

To update, run the new version and pick **Repair / update**. To remove it, run `DailyPortal.exe` again and pick **Uninstall**.

## How it works

`DailyPortal.exe` adds a small mod package to AC EVO and starts alongside the game from Steam. It talks to acevo.gg for you and passes the races to the in-game portal. Your acevo.gg session stays on your PC.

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
