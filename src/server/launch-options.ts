/**
 * Steam launch-option strings for "start the companion with the game".
 *
 * Steam replaces %command% with the game's own launch command. The companion has to start
 * first and outlive the game window:
 *
 *   Windows  "<DailyPortal.exe>" --steam-run %command%
 *            (the exe starts the companion and then the rest of the line; it has no console,
 *            so no cmd window sits behind the game. See steam-run.ts)
 *   Linux    "<steam-launch.sh>" %command%
 *            (the exe is Windows-only; the script runs the source companion, then execs)
 *
 * The builders are pure so the quoting (spaces, ampersands, quotes) can be unit-tested.
 */
import { posix } from "node:path";
import { parseSteamRun, STEAM_RUN } from "./steam-run.ts";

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

/** Quote one path or setting. A quote inside a Windows path is not representable. */
export function windowsQuote(value: string): string {
  return `"${value.replace(/"/g, "")}"`;
}

/** The Windows launch-option line. */
export function windowsLaunchOption(context: LaunchContext): string {
  return windowsPrefix(context) + COMMAND;
}

const COMMAND = "%command%";

function windowsPrefix(context: LaunchContext): string {
  const program = context.command.filter((arg) => arg !== "--steam");
  if (!program.length) throw new Error("launch option needs a program");
  const env: string[] = [];
  if (context.port) env.push(`--env=ACE_DAILY_PORTAL_PORT=${context.port}`);
  // A trailing backslash would escape the closing quote.
  if (context.savedGamesDir) env.push(`--env=ACE_SAVED_GAMES_DIR=${context.savedGamesDir.replace(/\\+$/, "")}`);
  return `${[...program, ...env].map(windowsQuote).join(" ")} ${STEAM_RUN} `;
}

// Our own part of a line: today's, and every cmd form earlier versions printed or saved.
const OUR_PREFIXES = [
  /^"[^"]*"(?: "[^"]*")*? --steam-run */i,
  /^cmd(?:\.exe)? \/c (?:set "ACE_[A-Z_]+=[^"]*" && )*start "" \/min "[^"]*"(?: "[^"]*")*? "?--steam"? &&? */i,
];
const OUR_PROGRAM = /"[^"]*(?:DailyPortal[^"\\/]*\.exe|(?:main|entry)\.ts)"/i;

function ourPrefix(line: string): string | null {
  for (const pattern of OUR_PREFIXES) {
    const prefix = line.match(pattern)?.[0];
    if (prefix && OUR_PROGRAM.test(prefix)) return prefix;
  }
  return null;
}

export type AddResult = { ok: true; value: string } | { ok: false; reason: string };

/**
 * The player's launch options with the companion in front. What they had stays character for
 * character behind it, and runs the same way Steam ran it: no shell reads the line.
 */
export function addToLaunchOptions(existing: string, context: LaunchContext): AddResult {
  const ours = ourPrefix(existing);
  const rest = (ours ? existing.slice(ours.length) : existing).trim();
  const prefix = windowsPrefix(context);
  if (!rest) return { ok: true, value: prefix + COMMAND };

  if (/[\r\n]/.test(rest)) return { ok: false, reason: "they span several lines" };
  if (rest.replace(/"[^"]*"/g, "").includes('"')) return { ok: false, reason: "a quote is not closed" };
  const commands = rest.split(COMMAND).length - 1;
  if (commands > 1) return { ok: false, reason: "they contain %command% twice" };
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

/** The companion's own settings (port, save folder) in the launch options; null when it is not in them. */
export function launchOptionEnv(existing: string): Record<string, string> | null {
  const ours = ourPrefix(existing);
  if (!ours) return null;
  return parseSteamRun(ours + COMMAND)?.env ?? {};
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

/** Where `cli steam-launch --write` puts the wrapper on Linux (never used on Windows). */
export function wrapperPath(dataDir: string): string {
  return posix.join(dataDir, "steam-launch.sh");
}
