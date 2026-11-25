/**
 * Steam's wrapper mode on Windows:  "DailyPortal.exe" --steam-run <whatever Steam would run>
 *
 * The exe has no console, so unlike `cmd /c start ... & game` nothing appears on screen. It
 * starts the companion, then the rest of the line exactly as Steam wrote it, and stays until that
 * exits so Steam sees the game as running. The game must start whatever happens to the companion,
 * so this file imports nothing that touches disk, network or settings.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { messageBox, rawCommandLine } from "./windows-native.ts";

export const STEAM_RUN = "--steam-run";
/** Settings the launch option may carry for the companion (a custom port or save folder). */
const ENV_KEYS = ["ACE_DAILY_PORTAL_PORT", "ACE_SAVED_GAMES_DIR"];

interface Token {
  text: string;
  /** Where the next token may start. */
  end: number;
}

/** One token of a Windows command line, quotes removed. */
function token(line: string, from: number): Token | null {
  let at = from;
  while (at < line.length && /\s/.test(line[at])) at += 1;
  if (at >= line.length) return null;
  let text = "";
  let quoted = false;
  while (at < line.length && (quoted || !/\s/.test(line[at]))) {
    if (line[at] === '"') quoted = !quoted;
    else text += line[at];
    at += 1;
  }
  return { text, end: at };
}

export interface SteamRun {
  program: string;
  /** Everything after the program, untouched. */
  rest: string;
  env: Record<string, string>;
}

/** Split `"exe" [--env=KEY=VALUE] --steam-run <program> <rest>`. Null when there is no program. */
export function parseSteamRun(line: string, exists: (path: string) => boolean = existsSync): SteamRun | null {
  const env: Record<string, string> = {};
  let at = 0;
  for (;;) {
    const next = token(line, at);
    if (!next) return null;
    at = next.end;
    if (next.text === STEAM_RUN) break;
    const setting = next.text.match(/^--env=([A-Z_]+)=(.*)$/);
    if (setting && ENV_KEYS.includes(setting[1])) env[setting[1]] = setting[2];
  }

  const first = token(line, at);
  if (!first) return null;
  // CreateProcess also accepts an unquoted path with spaces: take the shortest one that exists.
  if (/[\\/]/.test(first.text) && !line.slice(at).trimStart().startsWith('"') && !exists(first.text)) {
    let longer = token(line, first.end);
    while (longer) {
      const candidate = line.slice(at, longer.end).trim();
      if (exists(candidate)) return { program: candidate, rest: line.slice(longer.end).trim(), env };
      longer = token(line, longer.end);
    }
  }
  return { program: first.text, rest: line.slice(first.end).trim(), env };
}

/** Run the command Steam passed. Resolves with its exit code. */
export function runCommand(run: SteamRun): Promise<number> {
  return new Promise((resolve, reject) => {
    const batch = /\.(bat|cmd)$/i.test(run.program);
    const quoted = `"${run.program}"`;
    const command = batch ? "cmd.exe" : run.program;
    const args = batch ? ["/d", "/s", "/c", `"${quoted} ${run.rest}"`] : run.rest ? [run.rest] : [];
    const child = spawn(command, args, {
      argv0: batch ? "cmd.exe" : quoted,
      // Verbatim: re-quoting could change what the game receives.
      windowsVerbatimArguments: true,
      // Not tied to this process: a problem here must never take the game down with it.
      detached: true,
      stdio: "ignore",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 0));
  });
}

/** The `--steam-run` entry point. */
export async function steamRun(companionArgs: string[]): Promise<number> {
  const run = parseSteamRun(rawCommandLine() ?? "");
  try {
    spawn(process.execPath, [...companionArgs, "--steam"], {
      env: { ...process.env, ...run?.env },
      detached: true,
      stdio: "ignore",
    })
      .on("error", () => undefined)
      .unref();
  } catch {
    // the game matters more
  }
  if (!run) return 0;
  try {
    return await runCommand(run);
  } catch (err) {
    messageBox(
      `AC EVO could not be started:\n\n${run.program}\n\n${err instanceof Error ? err.message : err}\n\n` +
        "Check the launch options in Steam (AC EVO > Properties > General).",
    );
    return 1;
  }
}
