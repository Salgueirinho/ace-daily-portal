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
import { spawn } from "node:child_process";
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
import { type ReleaseInfo, releaseAsset } from "./update-check.ts";

export const SUMS_ASSET = "SHA256SUMS.txt";
export const UPDATE_DIR = "update";
export const STATE_FILE = "update.json";
// The Bun runtime makes the compiled Windows exe ~110 MB; Linux/macOS downloads are gzipped.
export const MAX_UPDATE_BYTES = 200 * 1024 * 1024;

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

/** "Auto-update can run here": a packaged binary with a published build for this platform. */
export function autoUpdateSupported(
  platform: NodeJS.Platform = process.platform,
  compiled = IS_COMPILED,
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
  if (!DOWNLOAD_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) {
    throw new Error(`refusing to download from ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchBytes(url: string, fetchImpl: typeof fetch, maxBytes: number): Promise<Uint8Array> {
  assertDownloadUrl(url);
  const response = await fetchImpl(url, { redirect: "follow" });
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
  if (state) rmSync(stagedFile(state.version, dir, platform, arch), { force: true });
  rmSync(statePath(dir), { force: true });
}

/** Delete a half-finished swap (safe to call on every start; `.bak` is kept). */
export function cleanupOldExe(exePath = updateExecutablePath()): void {
  try {
    rmSync(`${exePath}.old`, { force: true });
  } catch {
    // in use or gone; the next start retries
  }
}

function batchValue(value: string): string {
  // Inside "set" everything is literal except "%", which doubles; a quote would end the value.
  return value.replace(/%/g, "%%").replace(/"/g, "");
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
 * The batch file that finishes the update after this process exits.
 *
 * tasklist is used instead of a shell wait because cmd has no "wait for pid" builtin, and
 * the loop is capped so a stuck instance cannot leave an invisible prompt behind forever.
 */
export function installScript(options: InstallScriptOptions): string {
  const relaunch = options.relaunch ? "1" : "0";
  return [
    "@echo off",
    "setlocal EnableExtensions",
    `set "EXE=${batchValue(options.exePath)}"`,
    'set "BAK=%EXE%.bak"',
    `set "NEW=${batchValue(options.stagedFile)}"`,
    `set "PID=${options.pid}"`,
    "for /l %%i in (1,1,60) do (",
    '  tasklist /FI "PID eq %PID%" /NH 2>nul | find "%PID%" >nul',
    "  if errorlevel 1 goto install",
    "  timeout /t 1 /nobreak >nul",
    ")",
    "exit /b 1",
    ":install",
    'move /y "%EXE%" "%BAK%" >nul 2>nul',
    "if errorlevel 1 exit /b 1",
    'move /y "%NEW%" "%EXE%" >nul 2>nul',
    "if errorlevel 1 (",
    '  move /y "%BAK%" "%EXE%" >nul 2>nul',
    "  exit /b 1",
    ")",
    `if "${relaunch}"=="1" start "" /min "%EXE%" --login`,
    'del "%~dp0update.json" >nul 2>nul',
    "exit /b 0",
    "",
  ].join("\r\n");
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
  if (!autoUpdateSupported(platform, options.compiled ?? IS_COMPILED, process.arch)) return false;
  const exePath = options.exePath || updateExecutablePath();
  if (!existsSync(exePath) || !existsSync(staged.file)) return false;

  const windows = platform === "win32";
  const scriptPath = join(updateDir(options.dir), windows ? "install.cmd" : "install.sh");
  const relaunch = options.relaunch !== false;
  try {
    mkdirSync(dirname(scriptPath), { recursive: true, mode: 0o700 });
    const script = windows
      ? installScript({ exePath, stagedFile: staged.file, pid: options.pid ?? process.pid, relaunch })
      : posixInstallScript({
          exePath,
          stagedFile: staged.file,
          pid: options.pid ?? process.pid,
          relaunch,
          stateFile: statePath(options.dir),
        });
    writeFileSync(scriptPath, script, { mode: windows ? 0o600 : 0o700 });
    if (!windows) chmodSync(scriptPath, 0o700);
    if (options.start !== false) {
      if (windows) {
        spawn("cmd.exe", ["/c", scriptPath], { detached: true, stdio: "ignore", windowsHide: true }).unref();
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
  if (!autoUpdateSupported(platform, options.compiled ?? IS_COMPILED, process.arch)) return false;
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
    // the state file stays; the checks below stop a second install of the same build
  }

  if (options.relaunch === false) return true;

  try {
    spawn(exePath, options.args ?? process.argv.slice(1), {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
  } catch {
    // installed but not restarted; the next Steam launch picks it up
  }
  return true;
}
