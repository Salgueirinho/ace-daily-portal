/**
 * The self-updater behind "Install updates automatically".
 *
 * Check-only updates are enough for a source checkout, but a packaged companion cannot
 * replace itself while it runs. So:
 *
 *   1. stage   download this platform's binary from the GitHub release, check it against
 *              the release's SHA256SUMS.txt, and keep it in <data>/update/.
 *   2. install the next time the companion closes: a tiny script waits for this process to
 *              exit, moves the new binary into place and (optionally) starts it again.
 *              Windows uses install.cmd, Linux/macOS install.sh. Nothing is swapped while
 *              the portal is in use.
 *
 * A hard kill (Task Manager, power loss) leaves the staged file behind; `applyOnStartup()`
 * installs it after renaming the running binary aside, then re-executes it. One previous
 * build is kept as `<binary>.bak` so a bad release is a rename away from recovery.
 *
 * The asset names come from release-assets.ts, shared with the build script and the release
 * workflow. Everything platform-dependent is injectable for tests.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { assetName, downloadAssetName } from "./release-assets.ts";
import { compareVersions, currentVersion, isDevVersion, type ReleaseInfo, releaseAsset } from "./update-check.ts";

export const SUMS_ASSET = "SHA256SUMS.txt";
export const UPDATE_DIR = "update";
export const STATE_FILE = "update.json";
// The Bun runtime makes the compiled Windows exe ~110 MB; Linux/macOS downloads are gzipped.
export const MAX_UPDATE_BYTES = 200 * 1024 * 1024;
/** A stalled download must not block later attempts for the rest of the session. */
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

/** Only GitHub may answer an update download, redirects included. */
const DOWNLOAD_HOSTS = ["github.com", "objects.githubusercontent.com", "githubusercontent.com"];

export interface StagedUpdate {
  version: string;
  sha256: string;
  /** Absolute path of the verified exe waiting to be installed. */
  file: string;
  stagedAt: number;
}

interface StagedState {
  version: string;
  sha256: string;
  stagedAt: number;
}

export interface StageOptions {
  dir?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  maxBytes?: number;
  platform?: NodeJS.Platform;
  arch?: string;
}

export function updateDir(dir = dataDir()): string {
  return join(dir, UPDATE_DIR);
}

/** Where a downloaded binary waits: the release asset name plus the version. */
export function stagedFile(
  version: string,
  dir?: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const asset = assetName(platform, arch) ?? "DailyPortal";
  const windows = asset.toLowerCase().endsWith(".exe");
  const stem = windows ? asset.slice(0, -4) : asset;
  return join(updateDir(dir), `${stem}-${version}${windows ? ".exe" : ""}`);
}

function statePath(dir?: string): string {
  return join(updateDir(dir), STATE_FILE);
}

/** The running binary, with symlinks resolved so an update replaces the real file. */
export function updateExecutablePath(): string {
  try {
    return realpathSync(process.execPath);
  } catch {
    return process.execPath;
  }
}

/** A packaged release. A development build is never swapped for one. */
const REPLACEABLE = IS_COMPILED && !isDevVersion();

/** "Auto-update can run here": a packaged binary with a published build for this platform. */
export function autoUpdateSupported(
  platform: NodeJS.Platform = process.platform,
  compiled = REPLACEABLE,
  arch: string = process.arch,
): boolean {
  return compiled && assetName(platform, arch) !== null;
}

/** `sha256sum` output: "<hex>  DailyPortal.exe" (a "*" marks binary mode). */
export function parseChecksums(text: string): Record<string, string> {
  const checksums: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (!match) continue;
    const name = match[2].trim().replace(/^\.\//, "");
    if (name) checksums[name] = match[1].toLowerCase();
  }
  return checksums;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertDownloadUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`not a download URL: ${url}`);
  }
  if (parsed.protocol !== "https:") throw new Error(`refusing to download over ${parsed.protocol}`);
  if (!DOWNLOAD_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) {
    throw new Error(`refusing to download from ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchBytes(url: string, fetchImpl: typeof fetch, maxBytes: number): Promise<Uint8Array> {
  assertDownloadUrl(url);
  const response = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}`);
  if (response.url) {
    // A redirect may land on the asset host; https://github.com itself also checks out.
    assertDownloadUrl(response.url);
  }
  const declared = Number(response.headers.get("content-length") || "0");
  if (declared > maxBytes) throw new Error(`download is larger than ${maxBytes} bytes`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw new Error(`download is larger than ${maxBytes} bytes`);
  if (bytes.length === 0) throw new Error("download was empty");
  return bytes;
}

async function fetchText(url: string, fetchImpl: typeof fetch): Promise<string> {
  const bytes = await fetchBytes(url, fetchImpl, 1024 * 1024);
  return new TextDecoder().decode(bytes);
}

function writeState(state: StagedState, dir?: string): void {
  const file = statePath(dir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
}

/** Download and verify a release; leaves nothing behind when the check fails. */
export async function stageFromRelease(release: ReleaseInfo, options: StageOptions = {}): Promise<StagedUpdate> {
  const fetchImpl = options.fetchImpl || fetch;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const asset = assetName(platform, arch);
  const downloadName = downloadAssetName(platform, arch);
  if (!asset || !downloadName) throw new Error(`no companion build for ${platform} ${arch}`);
  const download = releaseAsset(release, downloadName);
  const sums = releaseAsset(release, SUMS_ASSET);
  if (!download) throw new Error(`release ${release.version} has no ${downloadName}`);
  if (!sums) throw new Error(`release ${release.version} has no ${SUMS_ASSET}`);

  const expected = parseChecksums(await fetchText(sums.url, fetchImpl))[downloadName];
  if (!expected) throw new Error(`${SUMS_ASSET} has no entry for ${downloadName}`);

  const maxBytes = options.maxBytes ?? MAX_UPDATE_BYTES;
  const bytes = await fetchBytes(download.url, fetchImpl, maxBytes);
  const sha256 = sha256Hex(bytes);
  if (sha256 !== expected) throw new Error(`checksum mismatch for ${downloadName}`);
  // Windows ships the exe raw; the POSIX assets are gzipped to keep the update small.
  const binary = downloadName.endsWith(".gz") ? new Uint8Array(gunzipSync(bytes)) : bytes;

  const target = stagedFile(release.version, options.dir, platform, arch);
  // A superseded download is never installed; do not leave 110 MB of it behind.
  const previous = readState(options.dir);
  if (previous && previous.version !== release.version) clearStaged(options.dir, platform, arch);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const part = `${target}.part`;
  writeFileSync(part, binary, { mode: 0o600 });
  renameSync(part, target);
  try {
    chmodSync(target, 0o700);
  } catch {
    // Windows has no POSIX mode
  }

  const stagedAt = options.now ? options.now() : Date.now();
  writeState({ version: release.version, sha256, stagedAt }, options.dir);
  return { version: release.version, sha256, file: target, stagedAt };
}

function readState(dir?: string): StagedState | null {
  try {
    const raw = JSON.parse(readFileSync(statePath(dir), "utf-8")) as Record<string, unknown>;
    const version = typeof raw.version === "string" ? raw.version : "";
    const sha256 = typeof raw.sha256 === "string" ? raw.sha256 : "";
    const stagedAt = typeof raw.stagedAt === "number" ? raw.stagedAt : 0;
    if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/i.test(sha256)) return null;
    return { version, sha256, stagedAt };
  } catch {
    return null;
  }
}

/** A verified binary waiting to be installed, or null. */
export function readStaged(
  dir?: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): StagedUpdate | null {
  const state = readState(dir);
  if (!state) return null;
  const file = stagedFile(state.version, dir, platform, arch);
  if (!existsSync(file)) return null;
  return { ...state, file };
}

export function stagedVersion(
  dir?: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  return readStaged(dir, platform, arch)?.version ?? null;
}

export function clearStaged(
  dir?: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): void {
  const state = readState(dir);
  for (const file of [state ? stagedFile(state.version, dir, platform, arch) : null, statePath(dir)]) {
    try {
      if (file) rmSync(file, { force: true });
    } catch {
      // locked (an antivirus scan); pendingUpdate() keeps it from being installed twice
    }
  }
}

/**
 * The staged update worth installing. A staged build that is not newer than this one (the
 * player installed a later release by hand, or it is already running) is discarded: installing
 * it would be a downgrade, or an endless restart loop.
 */
export function pendingUpdate(
  dir?: string,
  current = currentVersion(),
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): StagedUpdate | null {
  // A development build shares the data folder with an installed release: leave its download.
  if (isDevVersion(current)) return null;
  const staged = readStaged(dir, platform, arch);
  if (!staged) return null;
  if (compareVersions(staged.version, current) > 0) return staged;
  clearStaged(dir, platform, arch);
  return null;
}

/** Delete a half-finished swap (safe to call on every start; `.bak` is kept). */
export function cleanupOldExe(exePath = updateExecutablePath()): void {
  try {
    rmSync(`${exePath}.old`, { force: true });
  } catch {
    // in use or gone; the next start retries
  }
}

export interface InstallScriptOptions {
  exePath: string;
  stagedFile: string;
  pid: number;
  relaunch: boolean;
  /** update.json to remove after the swap; defaults to the staged file's folder. */
  stateFile?: string;
}

/**
 * The environment install.cmd reads. cmd decodes a batch file in the OEM code page, so a path
 * written into it ("C:\Users\Gonçalo") comes out wrong; environment variables are Unicode, and
 * their expansion is not parsed again ("%" and "&" stay literal inside quotes).
 */
export function installEnv(options: InstallScriptOptions): Record<string, string> {
  return {
    DP_UPDATE_EXE: options.exePath,
    DP_UPDATE_NEW: options.stagedFile,
    DP_UPDATE_STATE: options.stateFile ?? join(dirname(options.stagedFile), STATE_FILE),
    DP_UPDATE_PID: String(options.pid),
    DP_UPDATE_RELAUNCH: options.relaunch ? "1" : "0",
  };
}

/**
 * The batch file that finishes the update after this process exits; see installEnv() for its
 * inputs.
 *
 * tasklist is used instead of a shell wait because cmd has no "wait for pid" builtin, and
 * the loop is capped so a stuck instance cannot leave an invisible prompt behind forever.
 * Tools are called by full path (Git for Windows puts its own "find" on PATH), and "ping" is
 * the sleep: "timeout" refuses to run without a console input.
 */
export function installScript(): string {
  return [
    "@echo off",
    "setlocal EnableExtensions DisableDelayedExpansion",
    'set "SYS=%SystemRoot%\\System32"',
    'set "BAK=%DP_UPDATE_EXE%.bak"',
    "for /l %%i in (1,1,60) do (",
    '  "%SYS%\\tasklist.exe" /FI "PID eq %DP_UPDATE_PID%" /NH 2>nul | "%SYS%\\find.exe" " %DP_UPDATE_PID% " >nul',
    "  if errorlevel 1 goto install",
    '  "%SYS%\\ping.exe" -n 2 127.0.0.1 >nul',
    ")",
    "exit /b 1",
    ":install",
    'move /y "%DP_UPDATE_EXE%" "%BAK%" >nul 2>nul',
    "if errorlevel 1 exit /b 1",
    'move /y "%DP_UPDATE_NEW%" "%DP_UPDATE_EXE%" >nul 2>nul',
    "if errorlevel 1 (",
    '  move /y "%BAK%" "%DP_UPDATE_EXE%" >nul 2>nul',
    "  exit /b 1",
    ")",
    'del "%DP_UPDATE_STATE%" >nul 2>nul',
    'if "%DP_UPDATE_RELAUNCH%"=="1" start "" /min "%DP_UPDATE_EXE%" --login',
    "exit /b 0",
    "",
  ].join("\r\n");
}

/**
 * Run a cmd line that outlives this process, with no window of its own. The short-lived cmd
 * gets a hidden console and `start /b` leaves the real work running in it; a "detached" spawn
 * has no console at all, so every tool in the batch file would flash a new window.
 */
function startHidden(commandLine: string, env: Record<string, string>, cwd?: string): void {
  const result = spawnSync("cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
    cwd,
    env: { ...process.env, ...env },
    stdio: "ignore",
    windowsHide: true,
    windowsVerbatimArguments: true,
    timeout: 10_000,
  });
  if (result.error) throw result.error;
}

function shellValue(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The POSIX counterpart to installScript: wait for the companion PID, swap the binary,
 * restore the previous one if the move fails, then relaunch unless the game closed us.
 * A binary can be replaced while it runs on Linux/macOS, but waiting first keeps the
 * relaunch on the new build instead of racing the exiting process.
 */
export function posixInstallScript(options: InstallScriptOptions): string {
  const state = options.stateFile ?? join(dirname(options.stagedFile), STATE_FILE);
  const relaunch = options.relaunch ? "1" : "0";
  return [
    "#!/bin/sh",
    "# Generated by ACE Daily Portal: installs a verified update after this process exits.",
    "set -u",
    `EXE=${shellValue(options.exePath)}`,
    `NEW=${shellValue(options.stagedFile)}`,
    `STATE=${shellValue(state)}`,
    `PID=${options.pid}`,
    'BAK="$EXE.bak"',
    "i=0",
    'while kill -0 "$PID" 2>/dev/null; do',
    "  i=$((i + 1))",
    '  if [ "$i" -ge 300 ]; then exit 1; fi',
    "  sleep 0.2",
    "done",
    'mv -f "$EXE" "$BAK" || exit 1',
    'if ! mv -f "$NEW" "$EXE"; then',
    '  mv -f "$BAK" "$EXE" || true',
    "  exit 1",
    "fi",
    'chmod 755 "$EXE" 2>/dev/null || true',
    'rm -f "$STATE"',
    `if [ "${relaunch}" = "1" ]; then`,
    '  nohup "$EXE" --login >/dev/null 2>&1 &',
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

export interface InstallOnQuitOptions {
  exePath?: string;
  dir?: string;
  relaunch?: boolean;
  pid?: number;
  /** Overrides for tests: the swap only runs on the packaged Windows build. */
  platform?: NodeJS.Platform;
  compiled?: boolean;
  /** Write the script without starting it (tests). */
  start?: boolean;
}

/** Write and start the swap script. Returns false when this platform cannot self-update. */
export function installOnQuit(staged: StagedUpdate, options: InstallOnQuitOptions = {}): boolean {
  const platform = options.platform ?? process.platform;
  if (!autoUpdateSupported(platform, options.compiled ?? REPLACEABLE, process.arch)) return false;
  const exePath = options.exePath || updateExecutablePath();
  if (!existsSync(exePath) || !existsSync(staged.file)) return false;

  const windows = platform === "win32";
  const scriptPath = join(updateDir(options.dir), windows ? "install.cmd" : "install.sh");
  const relaunch = options.relaunch !== false;
  try {
    mkdirSync(dirname(scriptPath), { recursive: true, mode: 0o700 });
    const values: InstallScriptOptions = {
      exePath,
      stagedFile: staged.file,
      pid: options.pid ?? process.pid,
      relaunch,
      stateFile: statePath(options.dir),
    };
    const script = windows ? installScript() : posixInstallScript(values);
    writeFileSync(scriptPath, script, { mode: windows ? 0o600 : 0o700 });
    if (!windows) chmodSync(scriptPath, 0o700);
    if (options.start !== false) {
      if (windows) {
        // Run from its own folder by name: a data path with "&" or "%" never reaches cmd's parser.
        startHidden('start "" /b cmd.exe /d /c .\\install.cmd', installEnv(values), updateDir(options.dir));
      } else {
        spawn("/bin/sh", [scriptPath], { detached: true, stdio: "ignore" }).unref();
      }
    }
    return true;
  } catch {
    return false;
  }
}

export interface ApplyOnStartupOptions {
  exePath?: string;
  dir?: string;
  /** Arguments for the re-executed companion; defaults to this process's. */
  args?: string[];
  /** Start the new build minimized (Windows): a Steam or login launch has no window to show. */
  minimized?: boolean;
  /** Overrides for tests: the swap only runs on a packaged build with a release target. */
  platform?: NodeJS.Platform;
  compiled?: boolean;
  /** Install without re-executing (tests). */
  relaunch?: boolean;
}

/**
 * Install a staged update now, before the server starts: rename the running binary aside,
 * copy the verified one into its place, restart. Used after a hard kill, where the quit-time
 * script never ran. Returns false (and changes nothing) when the swap is not possible.
 */
export function applyOnStartup(staged: StagedUpdate, options: ApplyOnStartupOptions = {}): boolean {
  const platform = options.platform ?? process.platform;
  if (!autoUpdateSupported(platform, options.compiled ?? REPLACEABLE, process.arch)) return false;
  const exePath = options.exePath || updateExecutablePath();
  if (!existsSync(exePath) || !existsSync(staged.file)) return false;

  const aside = `${exePath}.old`;
  try {
    rmSync(aside, { force: true });
    renameSync(exePath, aside);
  } catch {
    return false;
  }

  try {
    copyFileSync(staged.file, exePath);
    if (platform !== "win32") chmodSync(exePath, 0o700);
  } catch {
    try {
      renameSync(aside, exePath);
    } catch {
      // the old binary is still on disk under .old, recoverable by hand
    }
    return false;
  }

  // Keep the previous build next to the new one, same as the on-quit installer.
  try {
    rmSync(`${exePath}.bak`, { force: true });
    renameSync(aside, `${exePath}.bak`);
  } catch {
    // an .old or .bak left behind is harmless
  }

  try {
    rmSync(staged.file, { force: true });
    clearStaged(options.dir, platform, process.arch);
  } catch {
    // the state file stays; pendingUpdate() stops a second install of the same build
  }

  if (options.relaunch === false) return true;

  // A compiled binary's argv is ["bun", "<embedded path>", ...args].
  const args = options.args ?? process.argv.slice(2);
  try {
    if (platform === "win32") {
      // A new console window: a detached child would have none, and the player's window
      // ("leave this open while you play") would silently disappear.
      const flags = args.filter((arg) => /^--[a-z-]+$/.test(arg)).join(" ");
      startHidden(`start "" ${options.minimized ? "/min " : ""}"%DP_UPDATE_EXE%" ${flags}`.trim(), {
        DP_UPDATE_EXE: exePath,
      });
    } else {
      spawn(exePath, args, { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // installed but not restarted; the next Steam launch picks it up
  }
  return true;
}
