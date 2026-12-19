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
import { copyFileSync, existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ensurePackage } from "../game/ensure.ts";
import { PACKAGE_NAME, uninstallPackage } from "../game/package.ts";
import { aceGameDir, aceSavedGamesDir } from "./discovery.ts";
import { chooseDialog, launchOptionDialog } from "./launch-dialog.ts";
import { addToLaunchOptions, type LaunchContext, removeFromLaunchOptions } from "./launch-options.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { steamAccounts, steamDir, steamRunning, writeLaunchOptions } from "./steam-config.ts";
import { VERSION } from "./version.ts";
import { infoBox, messageBox } from "./windows-native.ts";

const TITLE = `ACE Daily Portal ${VERSION}`;

/** Where Steam's launch option points: the installed copy, or bun + entry.ts from source. */
export function installedCommand(): string[] {
  if (!IS_COMPILED) return [process.execPath, join(import.meta.dir, "entry.ts")];
  return [join(dataDir(), "DailyPortal.exe")];
}

function installExe(): void {
  if (!IS_COMPILED) return;
  const target = installedCommand()[0];
  if (target.toLowerCase() === process.execPath.toLowerCase()) return;
  // Steam might be running the installed copy right now: then it stays, and so does its version.
  if (existsSync(target) && statSync(target).size === statSync(process.execPath).size) {
    try {
      copyFileSync(process.execPath, target);
    } catch {
      // in use; it is the same build
    }
    return;
  }
  copyFileSync(process.execPath, target);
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
    installExe();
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
      "Start AC EVO from Steam as usual: the companion starts with it, runs in the background and " +
      "closes with it. Open Racing > Daily Racing Portal in the game and sign in with Steam there.\n\n" +
      "To update or remove it later, run DailyPortal.exe again and pick Repair or Uninstall.",
    TITLE,
  );
  return 0;
}

export async function uninstall(): Promise<number> {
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
 * Double-clicking the exe: install on a fresh PC; once installed, ask whether to repair (which
 * also updates to this version) or uninstall, so nobody needs a terminal.
 */
export async function start(): Promise<number> {
  if (!isInstalled()) return setup();
  const choice = chooseDialog(
    TITLE,
    "ACE Daily Portal is already installed on this PC.\n\n" +
      "Repair reinstalls this version (use it to update, or if the portal stopped showing up in the game).",
    ["Repair / update", "Uninstall", "Cancel"],
  );
  if (choice === 0) return setup();
  if (choice === 1) return uninstall();
  return 0;
}
