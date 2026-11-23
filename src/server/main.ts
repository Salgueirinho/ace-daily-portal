/**
 * ACE Daily Portal -- the app players run (DailyPortal.exe, or `bun run start`).
 *
 * One window that does the whole setup and then stays open as the companion:
 *   1. installs or updates the in-game app in Saved Games\ACE;
 *   2. offers to install the ACE UI App Loader release that matches the game build;
 *   3. starts the companion server the in-game portal talks to.
 * Signing in to acevo.gg happens from the portal itself (SIGN IN WITH STEAM).
 */
import { existsSync } from "node:fs";
import { aceSavedGamesDir } from "./bridge.ts";
import { detectGameBuild, findLoaderRelease, installApp, installLoader, loaderInstalled, otherPackages } from "./install.ts";
import { IS_COMPILED } from "./paths.ts";
import { SELF } from "./config.ts";
import { enableStartup, startupStatus } from "./startup.ts";
import { startTray } from "./tray.ts";
import { checkForUpdate } from "./update-check.ts";
import { desktopNotify } from "./desktop-notify.ts";

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;

function ask(question: string, yesByDefault: boolean): boolean {
  if (process.argv.includes("--yes")) return true;
  if (!process.stdin.isTTY) return yesByDefault;
  const answer = prompt(`${question} ${yesByDefault ? "[Y/n]" : "[y/N]"}`);
  if (answer === null || answer.trim() === "") return yesByDefault;
  return /^y/i.test(answer.trim());
}

function holdWindow(): never {
  // A startup-entry window is minimized and nobody is there to press Enter.
  if (process.argv.includes("--login")) process.exit(1);
  // Double-clicked exes close their window on exit; keep the message readable.
  if (IS_COMPILED && process.stdin.isTTY) prompt("Press Enter to close.");
  process.exit(1);
}

async function alreadyRunning(): Promise<boolean> {
  try {
    const res = await fetch(`${SELF}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok && JSON.stringify(await res.json()).includes("ace-daily-portal");
  } catch {
    return false;
  }
}

async function setup(): Promise<void> {
  const ace = aceSavedGamesDir();
  console.log("");
  console.log(bold("  ACE DAILY PORTAL") + dim("  acevo.gg daily races inside Assetto Corsa EVO"));
  console.log("");

  if (!existsSync(ace)) {
    console.log(red("  ✗ Assetto Corsa EVO's save folder was not found:"));
    console.log(`    ${ace}`);
    console.log("    Start the game once (it creates the folder), then run this again.");
    holdWindow();
  }

  // 1. The in-game app.
  const app = await installApp(ace);
  console.log(green("  ✓ ") + `In-game app ${app.version} ${app.updated ? "installed" : "up to date"}`);

  // 2. The App Loader it runs in.
  if (loaderInstalled(ace)) {
    console.log(green("  ✓ ") + "ACE UI App Loader installed");
  } else {
    const build = detectGameBuild(ace);
    if (!build) {
      console.log(yellow("  ! ") + "ACE UI App Loader is not installed, and the game version is unknown");
      console.log("    (no game log yet). Start the game once, then run this again.");
    } else {
      let release = null;
      try {
        release = await findLoaderRelease(build);
      } catch (err) {
        console.log(yellow("  ! ") + `Could not check GitHub for the ACE UI App Loader: ${err instanceof Error ? err.message : err}`);
      }
      if (!release) {
        console.log(yellow("  ! ") + `No ACE UI App Loader release for game ${build} yet.`);
        console.log("    Check https://github.com/dreasgrech/ACEUIAppLoader/releases and install it by hand.");
      } else {
        console.log(yellow("  ! ") + "The in-game portal needs the ACE UI App Loader (a free community mod).");
        console.log(`    ${release.asset} (${Math.round(release.size / 1024)} KB) from github.com/dreasgrech/ACEUIAppLoader`);
        if (ask("    Download and install it now?", true)) {
          await installLoader(release, ace);
          console.log(green("  ✓ ") + `ACE UI App Loader ${release.tag} installed for game ${build}`);
        } else {
          console.log("    Skipped. The portal still works in your browser at " + SELF);
        }
      }
    }
  }

  const others = otherPackages(ace);
  if (others.length) {
    console.log(dim(`    Other mods found (${others.join(", ")}). If one of them also changes the in-car HUD,`));
    console.log(dim("    only one can win; removing mods\\ACEUIAppLoader.kspkg undoes the loader."));
  }

  // 3. A newer companion (best effort: silent when offline or GitHub has no release).
  const update = await checkForUpdate({ timeoutMs: 2500 });
  if (update && update.available) {
    console.log(yellow("  ! ") + `A newer companion is available: ${update.latest} (this is ${update.current})`);
    console.log(`    ${update.url}`);
  }

  // 4. Optional launch-at-login.
  if (process.argv.includes("--startup")) {
    const result = enableStartup();
    console.log(result.ok ? green("  ✓ ") + "Starts when you log in" : red("  ✗ ") + `Could not add the startup entry: ${result.error}`);
  } else if (!process.argv.includes("--no-startup")) {
    const startup = startupStatus();
    if (startup.supported && !startup.enabled) {
      console.log(dim(`    Optional: start it with your PC -> ${IS_COMPILED ? "DailyPortal.exe --startup" : "bun run cli startup on"}`));
    }
  }
}

if (await alreadyRunning()) {
  console.log(`ACE Daily Portal is already running (${SELF}). You can close this window.`);
  holdWindow();
}

try {
  await setup();
} catch (err) {
  console.log(red(`  ✗ Setup failed: ${err instanceof Error ? err.message : err}`));
  holdWindow();
}

console.log("");
const { shutdown, openInBrowser } = await import("./index.ts");

// The tray is Windows-only and best effort; the companion works without it.
const tray =
  process.argv.includes("--no-tray")
    ? null
    : startTray({
        log: (message) => {
          if (message.startsWith("tray icon unavailable")) console.log(yellow(`  ! ${message}`));
        },
        onAction: (action) => {
          if (action === "open") {
            openInBrowser(SELF);
          } else if (action === "quit") {
            shutdown();
          } else if (action === "update") {
            void checkForUpdate({ force: true }).then((update) => {
              if (!update) {
                desktopNotify("ACE Daily Portal", "Could not check GitHub for updates.", true);
              } else if (update.available) {
                desktopNotify("ACE Daily Portal update", `${update.latest} is available (you have ${update.current}). ${update.url}`, true);
              } else {
                desktopNotify("ACE Daily Portal", `You are on the latest version (${update.current}).`, true);
              }
            });
          }
        },
      });
if (tray) console.log(dim("  Tray:     right-click the icon to open the portal, check for updates or quit."));

console.log("");
console.log(bold("  Ready.") + " Leave this window open while you play.");
console.log("  In game: click DAILY PORTAL (top right) or press F7. Sign in with Steam from there.");
console.log(`  In a browser: ${bold(SELF)}`);
console.log("");
