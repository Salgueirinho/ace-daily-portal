/**
 * Support diagnostics: one sanitized text file a player can attach to a GitHub issue.
 *
 * Everything here is generated on the player's PC and stays there unless they choose to
 * share it. The companion never uploads it. What goes in:
 *   - the doctor report (paths, install state, bridge freshness, settings, auth state);
 *   - the `[DailyPortal]` lines from the newest game log;
 *   - the companion.log tail (Steam-quiet runs).
 *
 * What never goes in: `session.json`, cookies, CSRF tokens, join strings, server
 * addresses or passwords. Logs can contain all of those, so redactDiagnostics() runs over
 * the final text as a last line of defence.
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runDoctor } from "../scripts/doctor.ts";
import { aceSavedGamesDir } from "./discovery.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { currentVersion } from "./update-check.ts";

export const ISSUES_URL = "https://github.com/Salgueirinho/ace-daily-portal/issues";

const LOG_TAIL_BYTES = 256 * 1024;
const COMPANION_TAIL_BYTES = 32 * 1024;
const MAX_PORTAL_LINES = 80;

export interface DiagnosticsBundle {
  text: string;
  file: string;
}

/** Replace anything that must not leave the PC. Applied to the whole bundle. */
export function redactDiagnostics(input: string, env: Record<string, string | undefined> = process.env): string {
  let text = input;

  // Cookie headers, including Set-Cookie.
  text = text.replace(/\b(?:set-)?cookie\s*:[^\r\n]*/gi, "Cookie: <redacted>");

  // Session, CSRF and bearer values (`key=value`, `key: value`, JSON).
  text = text.replace(
    /\b(_dino_session|remember_user_token|authenticity_token|csrf[-_]?token|access_token|refresh_token|x-csrf-token)\b(\s*["']?\s*[:=]\s*)(["'][^"'\r\n]*["']|[^\s;&,"'}\]]+)/gi,
    "$1$2<redacted>",
  );
  text = text.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>");

  // Game join strings and the server addresses next to them.
  // `joining 1.2.3.4:9623|901757` is the shape the adapter logs.
  text = text.replace(/\b\d{1,3}(?:\.\d{1,3}){3}:\d+\|[^\s"'<>]*/g, "<server>|<redacted>");
  text = text.replace(/\bjoin:[\w.-]+:\d+\|[^\s"'<>]*/gi, "join:<redacted>");
  text = text.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<server>");

  // Passwords in prose, JSON or query strings.
  text = text.replace(
    /\b(password|passwd|pwd)\b(\s*["']?\s*[:=]\s*)(["'][^"'\r\n]*["']|[^\s,;&"'}\]]+)/gi,
    "$1$2<redacted>",
  );

  // E-mail addresses (account names) and user names in paths.
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<email>");
  const home = env.HOME || env.USERPROFILE;
  if (home) text = text.split(home).join("~");
  // Any slash style and any case: logs carry C:\Users\, C:/Users/ and JSON's C:\\Users\\.
  text = text.replace(/(\b[A-Za-z]:[\\/]+Users[\\/]+)[^\\/\r\n"]+/gi, "$1<user>");
  text = text.replace(/(\/home\/|\/Users\/)[^/\r\n]+/g, "$1<user>");

  return text;
}

function tail(file: string, bytes: number): string {
  const size = statSync(file).size;
  const length = Math.min(bytes, size);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf-8");
}

/** The newest game log's DailyPortal/App Loader lines, newest last. */
function gameLogLines(): string {
  const ace = aceSavedGamesDir();
  const logs = join(ace, "Logs");
  if (!existsSync(logs)) return `(no Logs folder at ${logs})`;

  const files = readdirSync(logs)
    .filter((file) => /^log-.*\.txt$/.test(file))
    .map((file) => ({ file, at: statSync(join(logs, file)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  if (!files.length) return `(no log-*.txt files in ${logs})`;

  const path = join(logs, files[0].file);
  const lines = tail(path, LOG_TAIL_BYTES)
    .split(/\r?\n/)
    .filter((line) => line.includes("[DailyPortal]") || line.includes("ACEUIAppLoader"))
    .slice(-MAX_PORTAL_LINES);
  return lines.length ? `(${path})\n${lines.join("\n")}` : `(${path})\n(no [DailyPortal] lines in the tail)`;
}

/** companion.log only exists for Steam-quiet runs; it is a convenience, so tolerate its absence. */
function companionLog(): string {
  const path = join(dataDir(), "companion.log");
  if (!existsSync(path)) return "(no companion.log: the companion was not started by Steam)";
  return tail(path, COMPANION_TAIL_BYTES);
}

/**
 * Run the doctor and collect its lines. Doctor prints through console.log; during the
 * (rare, short) call its output is captured and restored, so the console is unchanged.
 */
async function doctorReport(): Promise<string> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" "));
  };
  try {
    await runDoctor();
  } catch (err) {
    lines.push(`(doctor failed: ${err instanceof Error ? err.message : String(err)})`);
  } finally {
    console.log = original;
  }
  return lines.join("\n");
}

function stamp(now = new Date()): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

/** Keep the folder tidy: at most five reports, newest kept. */
function pruneReports(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter((file) => /^diagnostics-.*\.txt$/.test(file))
      .map((file) => ({ file, at: statSync(join(dir, file)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const old of files.slice(5)) {
      unlinkSync(join(dir, old.file));
    }
  } catch {
    // cleanup is a convenience; never fail the report for it
  }
}

let building: Promise<DiagnosticsBundle> | null = null;

/**
 * Build the report and write it under the companion's data folder. One at a time: the doctor
 * report captures console.log, and two overlapping captures would leave it captured for good.
 */
export function buildDiagnostics(): Promise<DiagnosticsBundle> {
  building ??= writeReport().finally(() => {
    building = null;
  });
  return building;
}

async function writeReport(): Promise<DiagnosticsBundle> {
  const sections = [
    "ACE Daily Portal diagnostics",
    `Generated: ${new Date().toISOString()}`,
    `Version: ${currentVersion()} (${IS_COMPILED ? "packaged" : "source"})`,
    `Platform: ${process.platform} ${process.arch} · Bun ${Bun.version}`,
    `Paste this whole file into a new issue: ${ISSUES_URL}`,
    "It was generated on this PC and has not been uploaded anywhere.",
    "",
    "--- doctor ---",
    await doctorReport(),
    "",
    "--- in-game log ([DailyPortal] lines) ---",
    gameLogLines(),
    "",
    "--- companion.log (last 32 KB) ---",
    companionLog(),
    "",
  ];

  const text = redactDiagnostics(sections.join("\n"));
  const dir = join(dataDir(), "diagnostics");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `diagnostics-${stamp()}.txt`);
  writeFileSync(file, text, { mode: 0o600 });
  pruneReports(dir);
  return { text, file };
}
