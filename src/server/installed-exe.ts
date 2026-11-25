/**
 * The exe's fixed home on Windows: `%LOCALAPPDATA%\ACE Daily Portal\DailyPortal.exe`.
 *
 * Players run the download from wherever the browser put it. Steam's launch option and the
 * launch-at-login shortcut need a path that stays, so turning either on copies the exe here and
 * points there; the download can then be deleted. Updates replace this copy in place.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dataDir, dataDirPath, IS_COMPILED } from "./paths.ts";
import { compareVersions, currentVersion, isDevVersion } from "./update-check.ts";

export interface InstalledExeOptions {
  dir?: string;
  /** The running exe. */
  current?: string;
  platform?: NodeJS.Platform;
  compiled?: boolean;
  version?: string;
  /** Version of an existing copy, or null when it does not answer. */
  versionOf?: (exe: string) => string | null;
}

export function installedExePath(dir = dataDirPath()): string {
  return join(dir, "DailyPortal.exe");
}

function samePath(a: string, b: string): boolean {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

function exeVersion(exe: string): string | null {
  try {
    const result = Bun.spawnSync([exe, "--version"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      timeout: 10_000,
    });
    return result.stdout.toString().match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** What launch options and shortcuts should start: the installed copy when there is one. */
export function companionExe(options: InstalledExeOptions = {}): string {
  const current = options.current ?? process.execPath;
  if ((options.platform ?? process.platform) !== "win32" || !(options.compiled ?? IS_COMPILED)) return current;
  const installed = installedExePath(options.dir);
  return existsSync(installed) ? installed : current;
}

/**
 * Copy the running exe to its fixed place unless that copy is newer, and return the path. A
 * development build has no real version, so it always goes there (and any release replaces it).
 * Without a packaged Windows exe there is nothing to copy.
 */
export function ensureInstalledExe(options: InstalledExeOptions = {}): string {
  const current = options.current ?? process.execPath;
  if ((options.platform ?? process.platform) !== "win32" || !(options.compiled ?? IS_COMPILED)) return current;
  const target = installedExePath(options.dir ?? dataDir());
  if (samePath(current, target)) return target;

  const bytes = readFileSync(current);
  if (existsSync(target)) {
    const mine = options.version ?? currentVersion();
    const version = isDevVersion(mine) ? mine : (options.versionOf ?? exeVersion)(target);
    const order = version ? compareVersions(version, mine) : -1;
    if (order > 0 || (order === 0 && readFileSync(target).equals(bytes))) return target;
  }

  const part = `${target}.part`;
  const aside = `${target}.old`;
  let moved = false;
  try {
    writeFileSync(part, bytes);
    if (existsSync(target)) {
      // A running exe cannot be overwritten, but it can be renamed; its next start cleans up.
      rmSync(aside, { force: true });
      renameSync(target, aside);
      moved = true;
    }
    renameSync(part, target);
  } catch (err) {
    rmSync(part, { force: true });
    if (moved && !existsSync(target)) renameSync(aside, target);
    throw err;
  }
  try {
    rmSync(aside, { force: true });
  } catch {
    // still running
  }
  return target;
}

/** Keep an existing copy up to date when the player runs a newer download. Best effort. */
export function refreshInstalledExe(options: InstalledExeOptions = {}): void {
  try {
    if (companionExe(options) !== (options.current ?? process.execPath)) ensureInstalledExe(options);
  } catch {
    // the copy stays as it was; it updates itself
  }
}
