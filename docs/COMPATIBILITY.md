# Compatibility

What this project has been checked against. AC EVO and the ACE UI App Loader are separate
moving parts: the companion can be fine while the loader needs a build that matches the game.

| Companion | AC EVO build | ACE UI App Loader | Status | Notes |
|---|---|---|---|---|
| 0.8.x | `0.9.1+release.6` | `v0.27.0` | ⚠️ expected | The versions the file-bridge notes and Gameface CSS checks were written against. Confirm on your PC with `bun run doctor --live` and a diagnostics report. |
| 0.8.x | another build | the loader release for that build | ❓ reported | Open an issue with the diagnostics report; it records both versions. |

**Status**

- ✅ tested — the author played a session on this combination.
- ⚠️ expected — documented/known-good, awaiting a fresh confirmation.
- ❓ reported — unverified; treat as best effort.

## Companion platforms

| Platform | State | Notes |
|---|---|---|
| Windows 10/11 | ✅ | The original path; tray, startup, updates and presence. |
| Linux x64 / arm64 (Proton) | ⚠️ expected | The packaged binary builds, installs the in-game app into the Proton prefix, serves the portal and preview, and self-updates. In-game confirmation on a real Linux/Deck session is still wanted. No tray by design. |
| macOS | ❌ not shipped | AC EVO has no native macOS build; a macOS companion would only serve the browser portal or CrossOver/Whisky. |

## Checking your install

```bash
bun run doctor            # offline: paths, install, bridge, settings
bun run doctor --live     # + two anonymous acevo.gg GETs to check the parser
```

After the companion installs or updates the loader, the Install section reports the exact
pair, for example:

```
  ✓ ACE UI App Loader  v0.27.0 for 0.9.1+release.6 (checksum verified, installed 2026-11-25)
```

Loaders installed by hand (before this metadata existed) show `version unknown` until the
companion installer runs again. The same line is in the portal's **DIAGNOSTICS** report, so
an issue includes the pair without extra questions.

## Releasing

Update this table before tagging a release when the game or the loader moved, and keep the
"expected" status honest until someone has actually driven with it.
