/**
 * Double-clicking DailyPortal.exe: install everything, asking only what it must.
 *
 *   1. copy the exe to %LOCALAPPDATA%\ACE Daily Portal (a fixed place for Steam to point at);
 *   2. build DailyPortal.kspkg for this game version and put it in Saved Games\ACE\mods;
 *   3. put the companion in front of AC EVO's Steam launch options, for every Steam account
 *      on this PC that has the game. Steam overwrites that file when it exits, so with Steam
 *      running the player pastes the line into Steam (or exits Steam and tries again); what
 *      they already had stays behind ours, untouched.
 *
 * `uninstall` undoes 2 and 3 (the session and the copied exe stay; delete the folder to clear
 * them). Questions and results are message boxes: the packaged exe has no console.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensurePackage } from "../game/ensure.ts";
import { PACKAGE_NAME, uninstallPackage } from "../game/package.ts";
import { aceGameDir, aceSavedGamesDir } from "./discovery.ts";
import { chooseDialog, launchOptionDialog } from "./launch-dialog.ts";
import { addToLaunchOptions, type LaunchContext, launchOptionEnv, removeFromLaunchOptions } from "./launch-options.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { loadSettings, saveSettings } from "./settings.ts";
import { steamAccounts, steamDir, steamRunning, writeLaunchOptions } from "./steam-config.ts";
import { companionAlreadyRunning } from "./steam-run.ts";
import { compareVersions, DEV_VERSION, VERSION } from "./version.ts";
import { askYesNo, infoBox, messageBox } from "./windows-native.ts";

const TITLE = `ACE Daily Portal ${VERSION}`;
/** The command that opens the companion without asking anything (see entry.ts). */
export const COMPANION = "companion";

/** Where Steam's launch option points: the installed copy, or bun + entry.ts from source. */
export function installedCommand(): string[] {
  if (!IS_COMPILED) return [process.execPath, join(import.meta.dir, "entry.ts")];
  return [join(dataDir(), "DailyPortal.exe")];
}

/**
 * Put `source` at `target`, also while `target` is running: Windows will not overwrite a running
 * exe but lets it be renamed, and it carries on from the renamed file. True when that was needed,
 * so what is running is still the old version.
 */
export function replaceExe(source: string, target: string): boolean {
  const old = `${target}.old`;
  try {
    rmSync(old, { force: true });
  } catch {
    // still running from an earlier update
  }
  try {
    copyFileSync(source, target);
    return false;
  } catch (err) {
    if (!existsSync(target)) throw err;
    if (readFileSync(source).equals(readFileSync(target))) return false; // in use, but the same build
  }
  if (existsSync(old)) {
    throw new Error("the old version is still running. Close AC EVO and the companion, then try again");
  }
  renameSync(target, old);
  try {
    copyFileSync(source, target);
  } catch (err) {
    rmSync(target, { force: true });
    renameSync(old, target);
    throw err;
  }
  return true;
}

/** True when the version being replaced is still running. */
function installExe(): boolean {
  if (!IS_COMPILED) return false;
  const target = installedCommand()[0];
  if (target.toLowerCase() === process.execPath.toLowerCase()) return false;
  return replaceExe(process.execPath, target);
}

/** The version in an exe's `--version` output, when it is newer than `current`. */
export function newerVersion(output: string, current = VERSION): string | null {
  const version = output.match(/\b\d+\.\d+\.\d+\b/)?.[0];
  return version && compareVersions(version, current) > 0 ? version : null;
}

/**
 * The installed version, when it is newer than this exe: the tray updates only the installed copy,
 * so the one a player downloaded first stays old. A development build never counts as older.
 */
async function newerInstalled(): Promise<string | null> {
  const [target] = installedCommand();
  if (!IS_COMPILED || VERSION === DEV_VERSION || target.toLowerCase() === process.execPath.toLowerCase()) return null;
  if (!existsSync(target)) return null;
  try {
    const run = Bun.spawn([target, "--version"], {
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      timeout: 10_000,
    });
    return newerVersion(await new Response(run.stdout).text());
  } catch {
    return null; // damaged or blocked: this exe is the better one
  }
}

/** Install this version, but do not replace a newer one without asking. */
async function setupUnlessOlder(): Promise<number> {
  const newer = await newerInstalled();
  if (
    newer &&
    !askYesNo(
      `Version ${newer} is installed, and this file is the older version ${VERSION}.\n\n` +
        "Replace the newer version with this older one?",
      TITLE,
    )
  ) {
    return 0;
  }
  return setup();
}

/** One account whose launch options need changing, and what they become. */
interface Pending {
  file: string;
  name: string | undefined;
  expected: string;
  value: string;
}

function writeAll(dir: string, pending: Pending[]): string[] {
  const notes: string[] = [];
  for (const p of pending) {
    try {
      writeLaunchOptions(p.file, { expected: p.expected, value: p.value, running: () => steamRunning(dir) });
      notes.push(`Steam launch option updated${p.name ? ` for ${p.name}` : ""}.`);
    } catch (err) {
      notes.push(
        `Could not change the launch option${p.name ? ` for ${p.name}` : ""}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  return notes;
}

/**
 * Change AC EVO's launch options for every Steam account that has the game. With Steam closed we
 * write them; with Steam running, the player either pastes the new value into Steam themselves or
 * exits Steam and tries again.
 */
function editLaunchOptions(
  change: (existing: string) => string | null,
  words: { instruction: string; retryDoes: string },
): string[] {
  const dir = steamDir();
  if (!dir) return ["Steam was not found, so the launch option was not changed."];
  const accounts = steamAccounts(dir);
  if (!accounts.length) return ["No Steam account on this PC has AC EVO's settings yet: launch it once from Steam."];
  const pending: Pending[] = [];
  for (const account of accounts) {
    const value = change(account.launchOptions);
    if (value === null || value === account.launchOptions) continue;
    pending.push({ file: account.file, name: account.name, expected: account.launchOptions, value });
  }
  if (!pending.length) return ["The Steam launch option was already set."];

  while (steamRunning(dir)) {
    const choice = launchOptionDialog({
      title: TITLE,
      instruction: words.instruction,
      value: pending[0].value,
      retryDoes: words.retryDoes,
    });
    if (choice === "pasted") {
      return [
        pending.length > 1
          ? "You pasted the launch option in Steam. Other Steam accounts on this PC get it next time you run this with Steam closed."
          : "You pasted the launch option in Steam.",
      ];
    }
    if (choice === "skip") return ["Skipped the Steam launch option."];
  }
  return writeAll(dir, pending);
}

export async function setup(): Promise<number> {
  const gameDir = aceGameDir();
  const saveDir = aceSavedGamesDir();
  if (!gameDir || !existsSync(join(gameDir, "content.kspkg"))) {
    messageBox("AC EVO's install folder was not found. Install the game from Steam first.", TITLE);
    return 1;
  }
  if (!existsSync(saveDir)) {
    messageBox(`${saveDir} does not exist yet. Launch AC EVO once from Steam, then run this again.`, TITLE);
    return 1;
  }

  const notes: string[] = [];
  try {
    if (installExe()) {
      notes.push(
        "The old version is still running: the new one takes over after you close the game and the companion.",
      );
    }
  } catch (err) {
    messageBox(`Could not copy DailyPortal.exe to ${dataDir()}: ${err instanceof Error ? err.message : err}`, TITLE);
    return 1;
  }

  const result = ensurePackage(gameDir, join(saveDir, "mods"), { force: true });
  if (result.error) {
    messageBox(`The in-game panel could not be built for this game version:\n\n${result.error}`, TITLE);
    return 1;
  }
  notes.push("In-game panel installed into Saved Games\\ACE\\mods.");

  // Repairing is for a portal that is not working, and this switch alone can be the reason.
  try {
    saveSettings({ ...loadSettings(), startWithGame: true });
  } catch (err) {
    notes.push(`Could not turn on "Start with game": ${err instanceof Error ? err.message : err}`);
  }

  const context: LaunchContext = { command: installedCommand() };
  notes.push(
    ...editLaunchOptions(
      (existing) => {
        const added = addToLaunchOptions(existing, context);
        return added.ok ? added.value : null;
      },
      { instruction: "Replace what's there with this line:", retryDoes: "adds it for you" },
    ),
  );

  infoBox(
    `${notes.join("\n")}\n\n` +
      "Start AC EVO from Steam as usual: the companion starts with it, shows an icon by the clock and " +
      "closes with it. Open Racing > Daily Racing Portal in the game and sign in with Steam there.\n\n" +
      "To update or remove it later, run DailyPortal.exe again and pick Repair or Uninstall.",
    TITLE,
  );
  return 0;
}

/**
 * Use the port and save folder Steam starts the companion with, and return the port. Values already
 * in the environment win. config.ts reads the port once, when it loads, so this file must not
 * import it (or anything that does) at the top.
 */
async function useLaunchOptionSettings(): Promise<number> {
  const dir = steamDir();
  const settings = dir ? steamAccounts(dir).map((account) => launchOptionEnv(account.launchOptions)) : [];
  const ours = settings.find((env) => env && Object.keys(env).length > 0) ?? {};
  for (const [key, value] of Object.entries(ours)) process.env[key] ||= value;
  return (await import("./config.ts")).PORT;
}

export async function uninstall(): Promise<number> {
  const port = await useLaunchOptionSettings();
  // It would keep running, and write to the folder removed below.
  if (await companionAlreadyRunning(String(port))) {
    messageBox(
      "The companion is still running, so nothing was removed.\n\n" +
        "Close AC EVO. If the companion's icon is still by the clock, right-click it and pick " +
        "Close companion app. Then uninstall again.",
      TITLE,
    );
    return 1;
  }
  const saveDir = aceSavedGamesDir();
  const mods = join(saveDir, "mods");
  const notes = editLaunchOptions((existing) => removeFromLaunchOptions(existing), {
    instruction: "Replace what's there with this line (empty means clear the box):",
    retryDoes: "removes it for you",
  });
  try {
    if (uninstallPackage(mods)) notes.push("Removed DailyPortal.kspkg.");
    rmSync(join(mods, "uiresources", "dailyportal-live"), { recursive: true, force: true });
  } catch (err) {
    notes.push(`Could not remove the package (is the game running?): ${err instanceof Error ? err.message : err}`);
  }
  infoBox(
    `${notes.join("\n")}\n\nYour acevo.gg session is kept in ${dataDir()}; delete that folder to clear it.`,
    TITLE,
  );
  return 0;
}

/** True when this PC already has the package or our launch option. */
function isInstalled(): boolean {
  if (existsSync(join(aceSavedGamesDir(), "mods", PACKAGE_NAME))) return true;
  const dir = steamDir();
  if (!dir) return false;
  return steamAccounts(dir).some((a) => removeFromLaunchOptions(a.launchOptions) !== null);
}

/**
 * Double-clicking the exe: install on a fresh PC; once installed, ask whether to open the companion
 * on its own, repair (which also updates to this version) or uninstall, so nobody needs a
 * terminal. Null when the companion is now running in this process: it ends when it is closed.
 */
export async function start(): Promise<number | null> {
  if (!isInstalled()) return setupUnlessOlder();
  const choice = chooseDialog(
    TITLE,
    "ACE Daily Portal is already installed on this PC.\n\n" +
      "Repair reinstalls this version (use it to update, or if the portal stopped showing up in the game).",
    ["Open companion", "Repair / update", "Uninstall", "Cancel"],
  );
  if (choice === 0) return openCompanion();
  if (choice === 1) return setupUnlessOlder();
  if (choice === 2) return uninstall();
  return 0;
}

/** Start the installed exe's companion, which outlives this process. */
function startInstalled(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(installedCommand()[0], [COMPANION], { detached: true, stdio: "ignore" });
    child.on("error", reject);
    child.on("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/** Run the companion on its own. A newer installed version is started in place of this one. */
export async function openCompanion(): Promise<number | null> {
  const port = await useLaunchOptionSettings();
  if (await companionAlreadyRunning(String(port))) {
    infoBox("The companion is already running: look for its icon by the clock.", TITLE);
    return 0;
  }
  if (await newerInstalled()) {
    try {
      await startInstalled();
      return 0;
    } catch (err) {
      console.error(`could not start the installed version, using this one: ${err}`);
    }
  }
  try {
    // The game may have been updated since the panel was installed.
    const panel = ensurePackage(aceGameDir(), join(aceSavedGamesDir(), "mods"));
    if (panel.error) console.error(`[setup] panel check failed: ${panel.error}`);
  } catch (err) {
    console.error(`[setup] panel check failed: ${err instanceof Error ? err.message : err}`);
  }
  try {
    await import("./index.ts");
    return null;
  } catch (err) {
    console.error(`could not open the companion: ${err}`);
    messageBox(
      `The companion could not start: ${err instanceof Error ? err.message : err}\n\n` +
        `Another program may be using port ${port}, or the companion is already running (look for its icon by the clock).`,
      TITLE,
    );
    return 1;
  }
}
