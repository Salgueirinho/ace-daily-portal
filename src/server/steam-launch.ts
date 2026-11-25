/**
 * "Start the companion with AC EVO", through Steam's launch options.
 *
 * Steam replaces %command% with the game's own command. On Windows the companion goes in front
 * of whatever the player already has there (steam-run.ts runs it), and setup can save that into
 * Steam's settings (see
 * steam-config.ts for the file rules). On Linux the option points at a small wrapper script,
 * because the companion has to start before Proton and keep running after the game window closes.
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { companionExe, ensureInstalledExe, installedExePath } from "./installed-exe.ts";
import {
  addToLaunchOptions,
  type LaunchContext,
  linuxLaunchOption,
  linuxWrapper,
  removeFromLaunchOptions,
  windowsLaunchOption,
  wrapperPath,
} from "./launch-options.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { type SteamAccount, steamAccounts, steamDir, steamRunning, writeLaunchOptions } from "./steam-config.ts";

/** What the launch option should start: the installed exe, or Bun plus this checkout's main.ts. */
export function launchContext(program = companionExe()): LaunchContext {
  const command = IS_COMPILED ? [program, "--steam"] : [process.execPath, join(import.meta.dir, "entry.ts"), "--steam"];
  const port = Number(process.env.ACE_DAILY_PORTAL_PORT) || undefined;
  return { command, port, savedGamesDir: process.env.ACE_SAVED_GAMES_DIR || null };
}

// ------------------------------------------------------------- remembered state

/** What setup wrote, so it can be undone exactly; or that the player said no. */
export interface SteamLaunchState {
  declined?: boolean;
  /** Per account folder: the options before and after. */
  accounts?: Record<string, { original: string; written: string }>;
}

function statePath(dir: string): string {
  return join(dir, "steam-launch.json");
}

export function readState(dir = dataDir()): SteamLaunchState {
  try {
    const raw = JSON.parse(readFileSync(statePath(dir), "utf-8")) as SteamLaunchState;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveState(state: SteamLaunchState, dir: string): void {
  try {
    writeFileSync(statePath(dir), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // only costs an exact undo or asking once more
  }
}

// ----------------------------------------------------------------------- plan

export type SteamPlan =
  | { kind: "no-steam" }
  | { kind: "manual"; account: SteamAccount; reason: string; line: string }
  | { kind: "done"; account: SteamAccount }
  | { kind: "change"; account: SteamAccount; value: string };

/** What adding the companion would do to the account that signed in last. */
export function planSteamLaunch(context: LaunchContext, dir: string | null = steamDir()): SteamPlan {
  const account = dir ? steamAccounts(dir)[0] : undefined;
  if (!account) return { kind: "no-steam" };
  const added = addToLaunchOptions(account.launchOptions, context);
  if (!added.ok) return { kind: "manual", account, reason: added.reason, line: windowsLaunchOption(context) };
  if (added.value === account.launchOptions) return { kind: "done", account };
  return { kind: "change", account, value: added.value };
}

export interface SteamEnvironment {
  dir: string | null;
  dataDir: string;
  running: () => boolean;
  log: (line: string) => void;
}

export function environment(): SteamEnvironment {
  const dir = steamDir();
  return {
    dir,
    dataDir: dataDir(),
    running: () => (dir ? steamRunning(dir) : true),
    log: (line) => console.log(line),
  };
}

function applyPlan(plan: Extract<SteamPlan, { kind: "change" }>, env: SteamEnvironment): void {
  const { account } = plan;
  writeLaunchOptions(account.file, { expected: account.launchOptions, value: plan.value, running: env.running });
  const state = readState(env.dataDir);
  const previous = state.accounts?.[account.id];
  // Moving the exe rewrites our own line: the original is still what came before the first one.
  const original = previous && previous.written === account.launchOptions ? previous.original : account.launchOptions;
  saveState(
    { accounts: { ...state.accounts, [account.id]: { original: withoutUs(original), written: plan.value } } },
    env.dataDir,
  );
}

/** Add the companion now. Never with Steam running; the error is ready to show. */
export function addSteamLaunch(
  env: SteamEnvironment = environment(),
  install: () => string = ensureInstalledExe,
  makeContext: (program: string) => LaunchContext = launchContext,
): { ok: boolean; error?: string } {
  try {
    if (env.running()) return { ok: false, error: "Close Steam first (Steam > Exit)." };
    const plan = planSteamLaunch(makeContext(install()), env.dir);
    if (plan.kind === "no-steam") return { ok: false, error: "AC EVO was not found in a Steam account on this PC." };
    if (plan.kind === "manual") return { ok: false, error: `Your launch options were left alone: ${plan.reason}.` };
    if (plan.kind === "change") applyPlan(plan, env);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Remember that the player does not want it, so setup stops suggesting it. */
export function declineSteamLaunch(dir = dataDir()): void {
  saveState({ ...readState(dir), declined: true }, dir);
}

/** A remembered "original" must never contain the companion itself. */
function withoutUs(options: string): string {
  const removed = removeFromLaunchOptions(options);
  return removed === null ? options : removed;
}

/** Take the companion out again, restoring the exact earlier text when it is known. */
export function removeSteamLaunch(env: SteamEnvironment = environment()): {
  changed: number;
  errors: string[];
} {
  const state = readState(env.dataDir);
  const errors: string[] = [];
  let changed = 0;
  for (const account of env.dir ? steamAccounts(env.dir) : []) {
    const saved = state.accounts?.[account.id];
    const value =
      saved && saved.written === account.launchOptions
        ? saved.original
        : removeFromLaunchOptions(account.launchOptions);
    if (value === null || value === account.launchOptions) continue;
    try {
      writeLaunchOptions(account.file, { expected: account.launchOptions, value, running: env.running });
      changed += 1;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  // Having removed it is a clear "no": setup must not offer it again on the next start.
  if (!errors.length) saveState({ declined: true }, env.dataDir);
  return { changed, errors };
}

// ------------------------------------------------------------------ interactive

export interface OfferOptions {
  /** Ask a yes/no question. */
  ask: (question: string, yesByDefault: boolean) => boolean;
  /** Show a message and read one line. Bun's prompt() returns null for a plain Enter. */
  readLine: (message: string) => string | null;
  /** Pause between checks while Steam closes. */
  sleep?: (ms: number) => void;
  env?: SteamEnvironment;
  /** Copies the exe to its fixed place and returns that path. */
  install?: () => string;
  context?: (program: string) => LaunchContext;
  /** Where install() will put it: the line shown has to be the line written. */
  program?: string;
}

const STEAM_EXIT_MS = 20_000;
const MAX_WAIT_PROMPTS = 20;

/** Enter (an empty line, or null from prompt()) means "go on"; only an explicit s skips. */
export function isSkip(answer: string | null): boolean {
  return /^\s*s/i.test(answer ?? "");
}

/** Ask for Steam to be closed and wait until it is. False when the player skips. */
function waitForSteamExit(env: SteamEnvironment, options: OfferOptions): boolean {
  const sleep = options.sleep ?? Bun.sleepSync;
  // The cap only matters when no one can answer (a closed input returns at once, every time).
  for (let i = 0; env.running(); i += 1) {
    if (i >= MAX_WAIT_PROMPTS) return false;
    env.log(
      i === 0
        ? "    Steam is running and would overwrite the change. Nothing has been changed yet."
        : "    Steam is still running.",
    );
    if (isSkip(options.readLine("    Close Steam (Steam > Exit), then press Enter. Or type s to skip:"))) return false;
    // Steam needs several seconds to save and go away after "Exit".
    if (!env.running()) return true;
    env.log("    Waiting for Steam to close...");
    for (let waited = 0; waited < STEAM_EXIT_MS && env.running(); waited += 1000) sleep(1000);
  }
  return true;
}

function showLine(env: SteamEnvironment, value: string): void {
  env.log("    To do it yourself: Steam > AC EVO > Properties > General > Launch Options:");
  env.log(`    ${value}`);
}

/** Setup's question. Changes nothing without a yes, and never closes Steam. */
export function offerSteamLaunch(options: OfferOptions): "done" | "skipped" | "postponed" | "added" | "failed" {
  const env = options.env ?? environment();
  const makeContext = options.context ?? launchContext;
  if (readState(env.dataDir).declined) return "skipped";

  const install = options.install ?? ensureInstalledExe;
  const target = options.program ?? installedExePath(env.dataDir);
  const plan = planSteamLaunch(makeContext(target), env.dir);
  if (plan.kind === "no-steam" || plan.kind === "manual") return "skipped";
  if (plan.kind === "done") {
    // Steam already points there, so the file has to exist (someone may have cleaned up).
    if (!existsSync(target)) install();
    return "done";
  }

  const { account } = plan;
  env.log("    Steam can start the companion together with AC EVO.");
  if (account.name) env.log(`    Steam account:  ${account.name}`);
  env.log(`    Launch options: ${account.launchOptions || "(none)"}`);
  env.log(`    Would become:   ${plan.value}`);
  if (!options.ask("    Add it? Your current options stay as they are.", true)) {
    saveState({ ...readState(env.dataDir), declined: true }, env.dataDir);
    env.log("    Skipped. DailyPortal.exe --steam-launch --write adds it later.");
    return "skipped";
  }

  try {
    const program = install();
    if (!waitForSteamExit(env, options)) {
      showLine(env, plan.value);
      return "postponed";
    }
    // Steam may have saved other options while closing: plan again from the file on disk.
    const fresh = planSteamLaunch(makeContext(program), env.dir);
    if (fresh.kind === "change") applyPlan(fresh, env);
    else if (fresh.kind !== "done") throw new Error("Steam's settings changed in the meantime");
    return "added";
  } catch (err) {
    env.log(`    Could not change Steam's launch options: ${err instanceof Error ? err.message : err}`);
    showLine(env, plan.value);
    return "failed";
  }
}

// --------------------------------------------------------------------- command

/** `--steam-launch [--write|--remove]` on Windows. Returns the exit code. */
export function windowsSteamLaunch(
  action: "print" | "write" | "remove",
  env: SteamEnvironment = environment(),
  install: () => string = ensureInstalledExe,
  makeContext: (program: string) => LaunchContext = launchContext,
): number {
  if (action === "remove") {
    const result = removeSteamLaunch(env);
    for (const error of result.errors) env.log(`Could not change Steam's launch options: ${error}. Close Steam first.`);
    if (!result.errors.length) {
      env.log(result.changed ? "Removed from Steam's launch options." : "Steam's launch options do not contain it.");
    }
    return result.errors.length ? 1 : 0;
  }

  let program: string;
  try {
    program = action === "write" ? install() : companionExe();
  } catch (err) {
    env.log(`Could not copy the companion to its folder: ${err instanceof Error ? err.message : err}`);
    return 1;
  }
  const context = makeContext(program);
  const plan = planSteamLaunch(context, env.dir);
  const line = plan.kind === "change" ? plan.value : windowsLaunchOption(context);

  if (action === "write") {
    if (plan.kind === "done") {
      env.log("Steam already starts the companion with AC EVO.");
      return 0;
    }
    if (plan.kind === "change") {
      try {
        applyPlan(plan, env);
        env.log(`Steam now starts the companion with AC EVO:\n\n${plan.value}`);
        return 0;
      } catch (err) {
        env.log(`Nothing was changed: ${err instanceof Error ? err.message : err}. Close Steam and run this again,`);
        env.log("or paste the line below yourself.\n");
      }
    }
  }

  if (plan.kind === "done") {
    env.log(`Steam already starts the companion with AC EVO:\n\n${plan.account.launchOptions}`);
    return 0;
  }
  if (plan.kind === "manual") {
    env.log(`Your current launch options were left alone (${plan.reason}):\n\n${plan.account.launchOptions}\n`);
    env.log("Put the part before %command% below in front of them.\n");
  }
  env.log("Steam > right-click AC EVO > Properties > General > Launch Options:\n");
  env.log(line);
  env.log("\nSteam replaces %command% with the game's own launch command.");
  if (plan.kind === "change" && plan.account.launchOptions) env.log("Your current launch options are kept in it.");
  return action === "write" ? 1 : 0;
}

/** The `steam-launch` command for this platform. Returns the exit code. */
export function steamLaunchCommand(args: string[]): number {
  const write = args.includes("--write");
  if (process.platform === "win32") {
    const code = windowsSteamLaunch(args.includes("--remove") ? "remove" : write ? "write" : "print");
    if (!IS_COMPILED) console.log("\nThis is a source checkout; players run DailyPortal.exe, which needs no Bun.");
    return code;
  }

  const file = wrapperPath(dataDir());
  if (args.includes("--remove")) {
    rmSync(file, { force: true });
    console.log(`Removed ${file}. Clear AC EVO's launch options in Steam too.`);
    return 0;
  }
  if (write) {
    writeFileSync(file, linuxWrapper(launchContext()), { mode: 0o755 });
    try {
      chmodSync(file, 0o755);
    } catch {
      // the mode flag above already covers it where supported
    }
    console.log(`Wrote ${file}\n`);
  }
  console.log("Steam > right-click AC EVO > Properties > General > Launch Options:\n");
  console.log(linuxLaunchOption(file));
  if (!existsSync(file)) {
    const example = IS_COMPILED ? `${process.execPath} --steam-launch --write` : "bun run cli steam-launch --write";
    console.log(`\nRun "${example}" first to create the wrapper.`);
  }
  return 0;
}
