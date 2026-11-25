/**
 * Reading and changing AC EVO's launch options in Steam's own settings file (Windows).
 *
 * Steam keeps them in `userdata/<account>/config/localconfig.vdf`, an undocumented text file
 * with hundreds of unrelated settings, so the rules here are strict:
 *   - only the one LaunchOptions value changes; every other byte stays as it was;
 *   - nothing is written while that Steam is running (it would write its own copy back);
 *   - a backup is kept, the result is read back, and anything unexpected restores it;
 *   - a file that does not look exactly as expected is left alone.
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ACE_APP_ID, steamRoots } from "./discovery.ts";

const APP_PATH = ["UserLocalConfigStore", "Software", "Valve", "Steam", "apps", ACE_APP_ID];
const KEY = "LaunchOptions";
/** SteamID64 of account 0: the folder under `userdata` is the rest. */
const STEAM_ID_BASE = 76561197960265728n;

// ------------------------------------------------------------------------ vdf

interface Token {
  kind: "string" | "open" | "close";
  /** Unescaped text of a string token. */
  text: string;
  start: number;
  end: number;
}

function tokenize(vdf: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < vdf.length) {
    const char = vdf[at];
    if (/\s/.test(char)) {
      at += 1;
    } else if (char === "{" || char === "}") {
      tokens.push({ kind: char === "{" ? "open" : "close", text: char, start: at, end: at + 1 });
      at += 1;
    } else if (char === '"') {
      const start = at;
      let text = "";
      at += 1;
      while (at < vdf.length && vdf[at] !== '"') {
        if (vdf[at] === "\\" && at + 1 < vdf.length) {
          const escaped = vdf[at + 1];
          text += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
          at += 2;
        } else {
          text += vdf[at];
          at += 1;
        }
      }
      if (at >= vdf.length) throw new Error("unterminated string");
      at += 1;
      tokens.push({ kind: "string", text, start, end: at });
    } else {
      throw new Error(`unexpected "${char}"`);
    }
  }
  return tokens;
}

function quoteVdf(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

interface AppBlock {
  /** The LaunchOptions value, or null when the key is not there. */
  value: string | null;
  valueStart: number;
  valueEnd: number;
  keyStart: number;
  /** Just after the block's "{". */
  bodyStart: number;
  /** The block's "}". */
  bodyEnd: number;
}

/** Find AC EVO's block. Null when there is none; throws when the file is not valid VDF. */
function findApp(vdf: string): AppBlock | null {
  const tokens = tokenize(vdf);
  const path: string[] = [];
  let block: AppBlock | null = null;
  let found: AppBlock | null = null;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === "close") {
      if (!path.length) throw new Error("unbalanced braces");
      if (block && path.length === APP_PATH.length) {
        block.bodyEnd = token.start;
        found = block;
        block = null;
      }
      path.pop();
      continue;
    }
    const next = tokens[i + 1];
    if (token.kind !== "string" || !next || next.kind === "close") throw new Error("unexpected structure");
    if (next.kind === "open") {
      path.push(token.text);
      const here =
        path.length === APP_PATH.length &&
        path.every((part, index) => part.toLowerCase() === APP_PATH[index].toLowerCase());
      if (here) {
        if (found) throw new Error("the game is listed twice");
        block = { value: null, valueStart: 0, valueEnd: 0, keyStart: 0, bodyStart: next.end, bodyEnd: 0 };
      }
    } else if (block && path.length === APP_PATH.length && token.text.toLowerCase() === KEY.toLowerCase()) {
      if (block.value !== null) throw new Error("LaunchOptions is listed twice");
      block.value = next.text;
      block.keyStart = token.start;
      block.valueStart = next.start;
      block.valueEnd = next.end;
    }
    i += 1;
  }
  if (path.length) throw new Error("unbalanced braces");
  return found;
}

/** AC EVO's launch options: null when the game has no block, "" when none are set. */
export function readLaunchOptions(vdf: string): string | null {
  const app = findApp(vdf);
  return app ? (app.value ?? "") : null;
}

/** The same file with AC EVO's launch options replaced. An empty value removes the key. */
export function replaceLaunchOptions(vdf: string, value: string): string {
  const app = findApp(vdf);
  if (!app) throw new Error("AC EVO is not in this Steam account's settings yet");
  if (/[\r\n\t]/.test(value)) throw new Error("launch options must be one line");

  if (app.value !== null) {
    if (value) return vdf.slice(0, app.valueStart) + quoteVdf(value) + vdf.slice(app.valueEnd);
    // Remove the whole line, indentation and line break included.
    const lineStart = vdf.lastIndexOf("\n", app.keyStart) + 1;
    const lineBreak = vdf.indexOf("\n", app.valueEnd);
    const tidy = lineBreak >= 0 && !vdf.slice(lineStart, app.keyStart).trim();
    if (tidy && !vdf.slice(app.valueEnd, lineBreak).trim()) return vdf.slice(0, lineStart) + vdf.slice(lineBreak + 1);
    return vdf.slice(0, app.keyStart) + vdf.slice(app.valueEnd);
  }
  if (!value) return vdf;
  const eol = vdf.includes("\r\n") ? "\r\n" : "\n";
  const closeIndent = vdf.slice(vdf.lastIndexOf("\n", app.bodyEnd) + 1, app.bodyEnd);
  const indent = `${/^\s*$/.test(closeIndent) ? closeIndent : ""}\t`;
  return `${vdf.slice(0, app.bodyStart)}${eol}${indent}"${KEY}"\t\t${quoteVdf(value)}${vdf.slice(app.bodyStart)}`;
}

// ------------------------------------------------------------------- accounts

export interface SteamAccount {
  /** The folder name under `userdata`. */
  id: string;
  /** The name shown in Steam, when known. */
  name: string;
  file: string;
  launchOptions: string;
}

/** Steam's install folder: `ACE_STEAM_DIR`, the registry, then the usual places. */
export function steamDir(env: Record<string, string | undefined> = process.env): string | null {
  if (env.ACE_STEAM_DIR) return env.ACE_STEAM_DIR;
  const candidates: string[] = [];
  if (process.platform === "win32") {
    try {
      const out = Bun.spawnSync(["reg.exe", "query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], {
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      }).stdout.toString();
      const path = out.match(/SteamPath\s+REG_SZ\s+(.+)/)?.[1].trim();
      if (path) candidates.push(path.replace(/\//g, "\\"));
    } catch {
      // no registry access: the usual folders still work
    }
  }
  candidates.push(...steamRoots(process.platform, env));
  return candidates.find((dir) => existsSync(join(dir, "userdata"))) ?? null;
}

interface LoginUser {
  name: string;
  rank: number;
}

/** Account names and who signed in last, from Steam's loginusers.vdf. Best effort. */
function loginUsers(dir: string): Map<string, LoginUser> {
  const users = new Map<string, LoginUser>();
  try {
    const text = readFileSync(join(dir, "config", "loginusers.vdf"), "utf-8");
    for (const match of text.matchAll(/"(\d{17})"\s*\{([^}]*)\}/g)) {
      const field = (key: string) => match[2].match(new RegExp(`"${key}"\\s+"([^"]*)"`, "i"))?.[1] ?? "";
      const latest = field("MostRecent") === "1" || field("AutoLogin") === "1";
      users.set(String(BigInt(match[1]) - STEAM_ID_BASE), {
        name: field("PersonaName"),
        rank: (latest ? 1e12 : 0) + (Number(field("timestamp")) || 0),
      });
    }
  } catch {
    // unnamed accounts still work
  }
  return users;
}

/** Accounts on this PC that have AC EVO, the one that signed in last first. */
export function steamAccounts(dir: string): SteamAccount[] {
  const userdata = join(dir, "userdata");
  if (!existsSync(userdata)) return [];
  const users = loginUsers(dir);
  const accounts: SteamAccount[] = [];
  for (const id of readdirSync(userdata)) {
    const file = join(userdata, id, "config", "localconfig.vdf");
    if (!/^\d+$/.test(id) || !existsSync(file)) continue;
    try {
      const launchOptions = readLaunchOptions(readText(file).text);
      if (launchOptions !== null) accounts.push({ id, name: users.get(id)?.name ?? "", file, launchOptions });
    } catch {
      // not a file this code understands: leave that account alone
    }
  }
  return accounts.sort((a, b) => (users.get(b.id)?.rank ?? 0) - (users.get(a.id)?.rank ?? 0));
}

/**
 * Is the Steam client in `dir` running? Anything unclear counts as running, because writing
 * under a live client loses the change.
 */
function steamQuery(): string[] {
  return [
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Process steam -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Path) { $_.Path } else { '?' } }; 'done'",
  ];
}

function steamAnswer(stdout: string, dir: string): boolean {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.pop() !== "done") return true;
  const key = (path: string) => path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return lines.some((path) => path === "?" || key(dirname(path)) === key(dir));
}

export function steamRunning(dir: string): boolean {
  if (process.platform !== "win32") return true;
  try {
    const result = Bun.spawnSync(steamQuery(), {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      timeout: 15_000,
    });
    return steamAnswer(result.stdout.toString(), dir);
  } catch {
    return true;
  }
}

/** The same without blocking the server: the setup page asks every few seconds. */
export async function steamRunningAsync(dir: string): Promise<boolean> {
  if (process.platform !== "win32") return true;
  try {
    const proc = Bun.spawn(steamQuery(), {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      timeout: 15_000,
    });
    return steamAnswer(await new Response(proc.stdout).text(), dir);
  } catch {
    return true;
  }
}

// --------------------------------------------------------------------- writing

function readText(file: string): { bytes: Buffer; text: string } {
  const bytes = readFileSync(file);
  const text = bytes.toString("utf-8");
  // Not UTF-8: writing it back would change bytes that are not ours.
  if (!Buffer.from(text, "utf-8").equals(bytes)) throw new Error("the file is not UTF-8");
  return { bytes, text };
}

export function backupPath(file: string): string {
  return `${file}.dailyportal.bak`;
}

export interface WriteOptions {
  /** What the caller showed the player; the write is refused if Steam changed it since. */
  expected: string;
  value: string;
  running: () => boolean;
}

/** Change one account's launch options. Throws, with the file as it was, when it cannot. */
export function writeLaunchOptions(file: string, options: WriteOptions): void {
  // Before anything touches Steam's folder; checked again right before the swap.
  if (options.running()) throw new Error("Steam is running");
  const before = readText(file);
  if (readLaunchOptions(before.text) !== options.expected) {
    throw new Error("the launch options changed in the meantime; run this again");
  }
  const after = replaceLaunchOptions(before.text, options.value);
  if (readLaunchOptions(after) !== options.value) throw new Error("the edited file did not read back correctly");
  if (after === before.text) return;

  writeFileSync(backupPath(file), before.bytes);
  const temporary = `${file}.dailyportal.tmp`;
  try {
    writeFileSync(temporary, after);
    if (options.running()) throw new Error("Steam is running");
    if (!readFileSync(file).equals(before.bytes)) throw new Error("Steam changed the file in the meantime");
    renameSync(temporary, file);
  } catch (err) {
    rmSync(temporary, { force: true });
    throw err;
  }
  if (readText(file).text !== after) {
    writeFileSync(file, before.bytes);
    throw new Error("the file did not read back correctly; the previous one was restored");
  }
}
