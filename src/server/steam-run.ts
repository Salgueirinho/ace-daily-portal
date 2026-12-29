/**
 * Steam's wrapper mode on Windows:  "DailyPortal.exe" --steam-run <whatever Steam would run>
 *
 * The exe has no console, so nothing appears on screen. It checks the mod package, starts the
 * rest of the line exactly as Steam wrote it, runs the companion beside it and stays until the
 * game exits so Steam sees it as running. The game must start whatever happens to the companion,
 * so this file imports nothing that touches disk, network or settings at load time.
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

/** Is AC EVO still running? Its Steam command may hand over to another process and exit early. */
function gameRunning(): boolean {
  if (process.platform !== "win32") return false;
  try {
    const out = Bun.spawnSync(["tasklist.exe", "/FI", "IMAGENAME eq AssettoCorsaEVO.exe", "/NH"], {
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    }).stdout.toString();
    return out.includes("AssettoCorsaEVO.exe");
  } catch {
    return false;
  }
}

export async function companionAlreadyRunning(port: string): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    return response.ok;
  } catch {
    return false;
  }
}

/** What the wrapper does with the companion this session: leave it off, reuse one, or start one. */
export function companionDecision(startWithGame: boolean, alreadyRunning: boolean): "off" | "reuse" | "start" {
  if (!startWithGame) return "off";
  return alreadyRunning ? "reuse" : "start";
}

/**
 * The `--steam-run` entry point: one process for the whole game session.
 *
 *   1. make sure DailyPortal.kspkg matches this game version and mod set (rebuilt if not);
 *   2. start the game exactly as Steam asked;
 *   3. run the companion (acevo.gg + the file bridge) next to it;
 *   4. exit once the game has closed, so Steam sees the session end.
 *
 * Steps 1 and 3 are loaded lazily and may fail: the game starts whatever happens to them.
 */
export async function steamRun(): Promise<number> {
  const run = parseSteamRun(rawCommandLine() ?? "");
  for (const [key, value] of Object.entries(run?.env ?? {})) process.env[key] = value;

  try {
    const { ensurePackage } = await import("../game/ensure.ts");
    const { aceGameDir, aceSavedGamesDir } = await import("./discovery.ts");
    const { join } = await import("node:path");
    ensurePackage(aceGameDir(), join(aceSavedGamesDir(), "mods"));
  } catch (err) {
    console.error(`[steam-run] package check failed: ${err}`);
  }

  if (!run) return 0;
  let game: Promise<number>;
  try {
    game = runCommand(run);
  } catch (err) {
    game = Promise.reject(err);
  }

  try {
    const port = process.env.ACE_DAILY_PORTAL_PORT || "41920";
    const { loadSettings } = await import("./settings.ts");
    const startWithGame = loadSettings().startWithGame;
    const decision = companionDecision(startWithGame, startWithGame && (await companionAlreadyRunning(port)));
    if (decision === "off") console.log('[steam-run] "Start with game" is off: only the game runs');
    else if (decision === "reuse") console.log("[steam-run] a companion is already running; using it");
    else await import("./index.ts");
  } catch (err) {
    console.error(`[steam-run] companion failed to start: ${err}`);
  }

  let code = 0;
  try {
    code = await game;
  } catch (err) {
    messageBox(
      `AC EVO could not be started:\n\n${run.program}\n\n${err instanceof Error ? err.message : err}\n\n` +
        "Check the launch options in Steam (AC EVO > Properties > General).",
    );
    return 1;
  }
  while (gameRunning()) await Bun.sleep(5000);
  console.log("[steam-run] the game closed; stopping");
  return code;
}
