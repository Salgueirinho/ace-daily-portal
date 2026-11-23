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

const PORT = 41920;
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
  // Double-clicked exes close their window on exit; keep the message readable.
  if (IS_COMPILED && process.stdin.isTTY) prompt("Press Enter to close.");
  process.exit(1);
}

async function alreadyRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1500) });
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
          console.log("    Skipped. The portal still works in your browser at http://127.0.0.1:41920");
        }
      }
    }
  }

  const others = otherPackages(ace);
  if (others.length) {
    console.log(dim(`    Other mods found (${others.join(", ")}). If one of them also changes the in-car HUD,`));
    console.log(dim("    only one can win; removing mods\\ACEUIAppLoader.kspkg undoes the loader."));
  }
}

if (await alreadyRunning()) {
  console.log("ACE Daily Portal is already running (http://127.0.0.1:41920). You can close this window.");
  holdWindow();
}

try {
  await setup();
} catch (err) {
  console.log(red(`  ✗ Setup failed: ${err instanceof Error ? err.message : err}`));
  holdWindow();
}

console.log("");
await import("./index.ts");
console.log("");
console.log(bold("  Ready.") + " Leave this window open while you play.");
console.log("  In game: click DAILY PORTAL (top right) or press F7. Sign in with Steam from there.");
console.log(`  In a browser: ${bold("http://127.0.0.1:41920")}`);
console.log("");
