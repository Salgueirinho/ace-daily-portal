/**
 * Steam launch-option strings for "start the companion with the game".
 *
 * Steam replaces %command% with the game's own launch command. The companion has to start
 * first and outlive the game window:
 *
 *   Windows  cmd /c start "" /min "<DailyPortal.exe>" --steam & %command%
 *            (Steam runs launch options with CreateProcess, hence cmd /c; "&" rather than "&&"
 *            so the game still starts when the exe was moved or deleted)
 *   Linux    "<steam-launch.sh>" %command%
 *            (the exe is Windows-only; the script runs the source companion, then execs)
 *
 * The builders are pure so the quoting (spaces, ampersands, quotes) can be unit-tested.
 */
import { posix } from "node:path";

export interface LaunchContext {
  /** What to start: the exe (compiled) or bun + main.ts (source). */
  command: string[];
  port?: number;
  /** Only included when it differs from the detected default. */
  savedGamesDir?: string | null;
}

/** Quote one argument for a POSIX shell / .sh wrapper. */
export function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Quote one argument for cmd.exe. A quote inside a Windows path is not representable. */
export function cmdQuote(value: string): string {
  return `"${value.replace(/"/g, "")}"`;
}

function windowsEnv(context: LaunchContext): string {
  const parts: string[] = [];
  if (context.port) parts.push(`set "ACE_DAILY_PORTAL_PORT=${context.port}"`);
  if (context.savedGamesDir)
    parts.push(`set "ACE_SAVED_GAMES_DIR=${context.savedGamesDir.replace(/%/g, "%%").replace(/"/g, "")}"`);
  return parts.length ? parts.join(" && ") + " && " : "";
}

/**
 * The Windows launch-option line. `start "" /min` keeps the console down in the taskbar
 * instead of flashing over the game.
 */
export function windowsLaunchOption(context: LaunchContext): string {
  return windowsPrefix(context) + COMMAND;
}

const COMMAND = "%command%";

function windowsPrefix(context: LaunchContext): string {
  const [program, ...args] = context.command;
  if (!program) throw new Error("launch option needs a program");
  const command = ["start", '""', "/min", cmdQuote(program), ...args.map(cmdQuote)].join(" ");
  return `cmd /c ${windowsEnv(context)}${command} & `;
}

// Our own part of a line, in every form this project has printed ("&&", unquoted --steam, the
// source checkout's bun + main.ts).
const OUR_PREFIX =
  /^cmd(?:\.exe)? \/c (?:set "ACE_[A-Z_]+=[^"]*" && )*start "" \/min "[^"]*"(?: "[^"]*")*? "?--steam"? &&? */i;
const OUR_PROGRAM = /"[^"]*(?:DailyPortal[^"\\/]*\.exe|main\.ts)"/i;

function ourPrefix(line: string): string | null {
  const prefix = line.match(OUR_PREFIX)?.[0];
  return prefix && OUR_PROGRAM.test(prefix) ? prefix : null;
}

export type AddResult = { ok: true; value: string } | { ok: false; reason: string };

/**
 * The player's launch options with the companion in front. What they had stays character for
 * character behind it; a line that would mean something else once cmd reads it is refused.
 */
export function addToLaunchOptions(existing: string, context: LaunchContext): AddResult {
  const ours = ourPrefix(existing);
  const rest = (ours ? existing.slice(ours.length) : existing).trim();
  const prefix = windowsPrefix(context);
  if (!rest) return { ok: true, value: prefix + COMMAND };

  if (/[\r\n]/.test(rest)) return { ok: false, reason: "they span several lines" };
  if (/^"?(?:[^"\s]*[\\/])?cmd(?:\.exe)?"?(?:\s|$)/i.test(rest)) return { ok: false, reason: "they already use cmd" };
  const outside = rest.replace(/"[^"]*"/g, "");
  if (outside.includes('"')) return { ok: false, reason: "a quote is not closed" };
  if (/[&|<>^()]/.test(outside)) return { ok: false, reason: "they contain characters cmd would interpret" };
  const commands = rest.split(COMMAND).length - 1;
  if (commands > 1) return { ok: false, reason: "they contain %command% twice" };
  if (rest.replace(COMMAND, "").includes("%")) return { ok: false, reason: "they contain a % cmd would expand" };
  // Without %command% Steam appends the text to the game's own command.
  return { ok: true, value: prefix + (commands ? rest : `${COMMAND} ${rest}`) };
}

/** The launch options without the companion, or null when it is not in them. */
export function removeFromLaunchOptions(existing: string): string | null {
  const ours = ourPrefix(existing);
  if (!ours) return null;
  const rest = existing.slice(ours.length).trim();
  return rest === COMMAND ? "" : rest;
}

function envPrefix(context: LaunchContext): string {
  const parts: string[] = [];
  if (context.port) parts.push(`ACE_DAILY_PORTAL_PORT=${posixQuote(String(context.port))}`);
  if (context.savedGamesDir) parts.push(`ACE_SAVED_GAMES_DIR=${posixQuote(context.savedGamesDir)}`);
  return parts.length ? parts.join(" ") + " " : "";
}

/** The wrapper script for Linux/Proton: start the companion, then run the game. */
export function linuxWrapper(context: LaunchContext): string {
  const [program, ...args] = context.command;
  if (!program) throw new Error("wrapper needs a program");
  const start = [posixQuote(program), ...args.map(posixQuote)].join(" ");
  return [
    "#!/bin/sh",
    "# Generated by ACE Daily Portal (--steam-launch --write).",
    "# Starts the ACE Daily Portal companion, then runs Steam's game command.",
    `${envPrefix(context)}nohup ${start} >/dev/null 2>&1 &`,
    'exec "$@"',
    "",
  ].join("\n");
}

/** The launch option that points Steam at the wrapper. */
export function linuxLaunchOption(wrapperPath: string): string {
  return `${posixQuote(wrapperPath)} %command%`;
}

/** Where `cli steam-launch --write` puts the wrapper on Linux/macOS (never used on Windows). */
export function wrapperPath(dataDir: string): string {
  return posix.join(dataDir, "steam-launch.sh");
}
