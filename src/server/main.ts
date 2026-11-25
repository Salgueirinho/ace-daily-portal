/**
 * ACE Daily Portal -- the app players run (DailyPortal.exe, or `bun run start`).
 *
 * Does the whole setup and then stays as the companion (on Windows a tray icon without a window,
 * whose questions live on the /setup page; elsewhere and from source, the terminal):
 *   1. installs or updates the in-game app in Saved Games\ACE;
 *   2. offers to install the ACE UI App Loader release that matches the game build;
 *   3. asks the two first-run questions (automatic updates, close with the game);
 *   4. starts the companion server the in-game portal talks to.
 * Signing in to acevo.gg happens from the portal itself (SIGN IN WITH STEAM).
 *
 * Started by Steam's launch option it runs quietly: no prompts, no "press Enter" window,
 * and (when the setting allows) it closes again when AC EVO does.
 */
import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ICON_FILE } from "./assets.ts";
import { aceSavedGamesDir } from "./bridge.ts";
import { PORT, SELF } from "./config.ts";
import { desktopNotify } from "./desktop-notify.ts";
import {
  detectGameBuild,
  findLoaderRelease,
  installApp,
  installLoader,
  loaderInstalled,
  otherPackages,
} from "./install.ts";
import { ensureInstalledExe, refreshInstalledExe } from "./installed-exe.ts";
import { openUrl } from "./open-url.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { hasSettingsFile, loadSettings, type Settings, saveSettings, updateSettings } from "./settings.ts";
import { needsSetup } from "./setup.ts";
import { disableStartup, enableStartup, startupStatus } from "./startup.ts";
import { steamLaunchCommand } from "./steam-launch.ts";
import { startTray } from "./tray.ts";
import { applyOnStartup, autoUpdateSupported, cleanupOldExe, pendingUpdate, stageFromRelease } from "./update-apply.ts";
import { cachedRelease, checkForUpdate, compareVersions, isDevVersion, versionLabel } from "./update-check.ts";
import { attachParentConsole, messageBox } from "./windows-native.ts";

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;

/** Started by Steam's launch option (`--steam`), the startup entry (`--login`) or `--quiet`. */
const QUIET = process.argv.includes("--steam") || process.argv.includes("--login") || process.argv.includes("--quiet");

/**
 * The packaged Windows exe is a tray app without a console: it never asks questions (the /setup
 * page does), logs to companion.log, and reports a fatal problem in a message box.
 */
const WINDOWLESS = IS_COMPILED && process.platform === "win32";

const PRINTS = ["--version", "--help", "-h", "--steam-launch", "--no-startup"];
if (WINDOWLESS && process.argv.some((arg) => PRINTS.includes(arg))) attachParentConsole();

if (process.argv.includes("--version")) {
  console.log(`ACE Daily Portal ${versionLabel()}`);
  process.exit(0);
}

if (process.argv.includes("--steam-launch")) {
  process.exit(steamLaunchCommand(process.argv.slice(2)));
}

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`ACE Daily Portal ${versionLabel()}`);
  console.log("");
  console.log("Usage: DailyPortal [options]");
  console.log("  --startup              add the launch-at-login entry");
  console.log("  --no-startup           remove the launch-at-login entry");
  console.log("  --steam                quiet launch for the Steam launch option");
  console.log("  --steam-launch         show the Steam launch option");
  console.log("  --steam-launch --write add it to Steam (Linux: write the wrapper script)");
  console.log("  --steam-launch --remove");
  console.log("                         take it out of Steam again");
  console.log("  --no-tray              do not start the tray icon");
  console.log("  --yes                  answer first-run questions with yes");
  console.log("  --version              print the version");
  process.exit(0);
}

// Removing the startup entry is a command, not a normal start: it works while the
// companion is already running instead of failing the "already running" check.
if (process.argv.includes("--no-startup") && !process.argv.includes("--startup")) {
  const removed = disableStartup();
  console.log(removed.ok ? "Launch at login removed" : removed.error || "Could not remove the startup entry.");
  process.exit(removed.ok ? 0 : 1);
}

/** Keep a log next to the session: a Steam-launched window is minimized and can go away. */
function enableQuietLog(): void {
  const file = join(dataDir(), "companion.log");
  const original = console.log.bind(console);
  const write = (line: string) => {
    try {
      if (existsSync(file) && statSync(file).size > 1024 * 1024) writeFileSync(file, "");
      appendFileSync(file, `[${new Date().toISOString()}] ${line.replace(/\x1b\[[0-9;]*m/g, "")}\n`);
    } catch {
      // the log is a convenience; never let it break startup
    }
  };
  console.log = (...args: unknown[]) => {
    const line = args.map((arg) => String(arg)).join(" ");
    write(line);
    original(line);
  };
}

function ask(question: string, yesByDefault: boolean): boolean {
  if (process.argv.includes("--yes")) return true;
  if (WINDOWLESS || QUIET || !process.stdin.isTTY) return yesByDefault;
  const answer = prompt(`${question} ${yesByDefault ? "[Y/n]" : "[y/N]"}`);
  if (answer === null || answer.trim() === "") return yesByDefault;
  return /^y/i.test(answer.trim());
}

/** A player who double-clicked has to see why nothing happens; Steam and login starts stay quiet. */
function fail(text: string): never {
  if (WINDOWLESS && !QUIET) messageBox(text);
  return holdWindow();
}

function holdWindow(): never {
  // Steam and the startup entry own a window nobody is looking at: fail fast instead.
  if (QUIET || process.argv.includes("--login")) process.exit(1);
  // Double-clicked exes close their window on exit; keep the message readable.
  if (IS_COMPILED && !WINDOWLESS && process.stdin.isTTY) prompt("Press Enter to close.");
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

/** Tell a companion that is already running to close with the game (Steam launch option). */
async function adoptRunningCompanion(): Promise<void> {
  try {
    await fetch(`${SELF}/api/watch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // the companion will keep running; the next launch tries again
  }
}

/** First-run choices, stored in settings.json. Skipped for Steam/startup launches. */
function firstRunSettings(): Settings {
  // A quiet launch must not consume the first-run questions: defaults apply until the
  // player opens the companion interactively (or changes them from the tray/in-game panel).
  if (WINDOWLESS || QUIET || !process.stdin.isTTY) return loadSettings();
  console.log(dim("    Two choices, changeable later from the tray, the in-game settings or the CLI:"));
  const autoUpdate = ask("    Install updates automatically?", true);
  const quitWithGame = ask("    Close the companion when AC EVO closes?", true);
  const saved = saveSettings({ version: 1, autoUpdate, quitWithGame });
  console.log(
    dim(
      `    Settings: updates ${saved.autoUpdate ? "automatic" : "manual"}, ` +
        `companion ${saved.quitWithGame ? "closes with the game" : "stays running"}`,
    ),
  );
  return saved;
}

async function setup(firstRun: boolean): Promise<Settings> {
  const ace = aceSavedGamesDir();
  console.log("");
  console.log(bold("  ACE DAILY PORTAL") + dim("  acevo.gg daily races inside Assetto Corsa EVO"));
  console.log("");

  if (!existsSync(ace)) {
    console.log(red("  ✗ Assetto Corsa EVO's save folder was not found:"));
    console.log(`    ${ace}`);
    console.log("    Start the game once (it creates the folder), then run this again.");
    if (!WINDOWLESS) holdWindow();
    return loadSettings(); // the setup page explains it and installs once the folder exists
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
        console.log(
          yellow("  ! ") +
            `Could not check GitHub for the ACE UI App Loader: ${err instanceof Error ? err.message : err}`,
        );
      }
      if (!release) {
        console.log(yellow("  ! ") + `No ACE UI App Loader release for game ${build} yet.`);
        console.log("    Check https://github.com/dreasgrech/ACEUIAppLoader/releases and install it by hand.");
      } else {
        console.log(yellow("  ! ") + "The in-game portal needs the ACE UI App Loader (a free community mod).");
        console.log(
          `    ${release.asset} (${Math.round(release.size / 1024)} KB) from github.com/dreasgrech/ACEUIAppLoader`,
        );
        if (WINDOWLESS) {
          console.log("    The setup page offers it.");
        } else if (ask("    Download and install it now?", true)) {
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

  // 3. First-run choices (before the update check says what happens to a new release).
  const settings = firstRun ? firstRunSettings() : loadSettings();

  // Starting with the game is offered on the setup page; here the copy Steam starts stays current.
  if (WINDOWLESS) refreshInstalledExe();

  // 4. A newer companion (best effort: silent when offline or GitHub has no release).
  const update = await checkForUpdate({ timeoutMs: 2500 });
  if (update && update.available) {
    console.log(yellow("  ! ") + `A newer companion is available: ${update.latest} (this is ${update.current})`);
    if (settings.autoUpdate && autoUpdateSupported()) {
      console.log("    Downloading it now; it installs when you close the companion.");
    } else {
      console.log(`    ${update.url}`);
    }
  }

  // 5. Optional launch-at-login.
  if (process.argv.includes("--startup")) {
    ensureInstalledExe();
    const result = enableStartup();
    console.log(
      result.ok
        ? green("  ✓ ") + "Starts when you log in"
        : red("  ✗ ") + `Could not add the startup entry: ${result.error}`,
    );
  } else {
    const startup = startupStatus();
    if (startup.supported && !startup.enabled) {
      console.log(
        dim(
          `    Optional: start it with your PC -> ${
            IS_COMPILED ? `${basename(process.execPath)} --startup` : "bun run cli startup on"
          }`,
        ),
      );
    }
  }

  return settings;
}

let staging: Promise<void> | null = null;

/**
 * Download and verify a newer release so it can install when the companion closes. One
 * download at a time: the tray's items and the startup check would share the same file.
 */
function stageUpdate(settings: Settings, announce = false): Promise<void> {
  staging ??= stageNow(settings, announce).finally(() => {
    staging = null;
  });
  return staging;
}

async function stageNow(settings: Settings, announce: boolean): Promise<void> {
  if (!settings.autoUpdate || !autoUpdateSupported()) return;
  const update = await checkForUpdate();
  if (!update || !update.available) return;

  const staged = pendingUpdate();
  if (staged && compareVersions(staged.version, update.latest) >= 0) {
    if (announce) {
      desktopNotify("ACE Daily Portal update", `${staged.version} installs when the companion closes.`, true);
    }
    return;
  }

  const release = cachedRelease();
  if (!release) return;

  try {
    const result = await stageFromRelease(release);
    console.log(green("  ✓ ") + `Update ${result.version} ready; it installs when you close the companion.`);
    desktopNotify("ACE Daily Portal update", `${result.version} downloaded. It installs when the companion closes.`);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.log(yellow("  ! ") + `Could not download ${update.latest}: ${reason}`);
    if (announce) desktopNotify("ACE Daily Portal update", `Could not download ${update.latest}: ${reason}`, true);
  }
}

/** The tray's "Check for updates": stage when automatic updates are on, else point at GitHub. */
async function checkNow(): Promise<void> {
  const settings = loadSettings();
  const update = await checkForUpdate({ force: true });
  if (!update) {
    desktopNotify("ACE Daily Portal", "Could not check GitHub for updates.", true);
    return;
  }
  if (!update.available) {
    desktopNotify(
      "ACE Daily Portal",
      isDevVersion(update.current)
        ? `This is a development build. The latest release is ${update.latest}.`
        : `You are on the latest version (${update.current}).`,
      true,
    );
    return;
  }
  if (settings.autoUpdate && autoUpdateSupported()) {
    await stageUpdate(settings, true);
    return;
  }
  desktopNotify(
    "ACE Daily Portal update",
    `${update.latest} is available (you have ${update.current}). ${update.url}`,
    true,
  );
}

if (QUIET || WINDOWLESS) enableQuietLog();

if (await alreadyRunning()) {
  if (QUIET) {
    // Launch-at-login plus the Steam launch option: reuse the running companion.
    await adoptRunningCompanion();
    process.exit(0);
  }
  if (WINDOWLESS) {
    // A second double click: show what is already running.
    openUrl(SELF);
    process.exit(0);
  }
  console.log(`ACE Daily Portal is already running (${SELF}). You can close this window.`);
  holdWindow();
}

// A staged update means the previous quit could not install it (hard kill, power loss).
if (autoUpdateSupported()) {
  cleanupOldExe();
  const staged = loadSettings().autoUpdate ? pendingUpdate() : null;
  if (staged && applyOnStartup(staged, { minimized: QUIET })) {
    console.log(`[update] ${staged.version} installed; restarting the companion.`);
    process.exit(0);
  }
}

const firstRun = !hasSettingsFile();
let settings: Settings;
try {
  settings = await setup(firstRun);
} catch (err) {
  console.log(red(`  ✗ Setup failed: ${err instanceof Error ? err.message : err}`));
  if (!WINDOWLESS) holdWindow();
  settings = loadSettings(); // the setup page shows what is missing and can try again
}

console.log("");
const { shutdown } = await import("./index.ts").catch((err: unknown) => {
  if ((err as { code?: string } | null)?.code === "EADDRINUSE") {
    console.log(red(`  ✗ Port ${PORT} is already used by another program.`));
    console.log("    Close that program, or set ACE_DAILY_PORTAL_PORT to a free port, then run this again.");
    return fail(
      `Port ${PORT} is already used by another program.\n\nClose that program and start ACE Daily Portal again.`,
    );
  }
  const reason = err instanceof Error ? err.message : String(err);
  console.log(red(`  ✗ The companion server did not start: ${reason}`));
  return fail(`ACE Daily Portal could not start:\n\n${reason}`);
});

// The tray is Windows-only and best effort; the companion works without it.
const tray = process.argv.includes("--no-tray")
  ? null
  : startTray({
      autoUpdate: settings.autoUpdate,
      iconFile: IS_COMPILED ? process.execPath : ICON_FILE,
      log: (message) => {
        if (!message.startsWith("tray icon unavailable")) return;
        console.log(yellow(`  ! ${message}`));
        // Without an icon or a window, this page is the only way to see and quit it.
        if (WINDOWLESS && !QUIET) openUrl(`${SELF}/setup`);
      },
      onAction: (action) => {
        if (action === "open") {
          openUrl(SELF);
        } else if (action === "settings") {
          openUrl(`${SELF}/setup`);
        } else if (action === "quit") {
          shutdown({ relaunch: false }); // quit means quit, also when an update installs
        } else if (action === "update") {
          void checkNow();
        } else if (action === "auto-update on" || action === "auto-update off") {
          const autoUpdate = action === "auto-update on";
          updateAutoUpdateSetting(autoUpdate);
        }
      },
    });
if (tray) {
  console.log(dim("  Tray:     right-click the icon to open the portal, check or auto-install updates, or quit."));
}

function updateAutoUpdateSetting(autoUpdate: boolean): void {
  const saved = updateSettings({ autoUpdate });
  desktopNotify(
    "ACE Daily Portal",
    saved.autoUpdate ? "Updates install automatically when the companion closes." : "Automatic updates are off.",
    false,
  );
  if (saved.autoUpdate) void stageUpdate(saved);
}

console.log("");
console.log(bold("  Ready.") + (WINDOWLESS ? " Running in the tray." : " Leave this window open while you play."));
console.log("  In game: click DAILY PORTAL (top right) or press F7. Sign in with Steam from there.");
console.log(`  In a browser: ${bold(SELF)}`);
console.log("");

// A double click has no window to show for itself: open the page that matters.
if (WINDOWLESS && !QUIET) openUrl(needsSetup() ? `${SELF}/setup` : SELF);

// Automatic updates: stage in the background so quitting stays instant.
if (settings.autoUpdate) void stageUpdate(settings);
