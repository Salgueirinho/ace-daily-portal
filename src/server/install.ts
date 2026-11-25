/**
 * Installing into Assetto Corsa EVO: the DailyPortal in-game app, and the ACE UI App Loader
 * it runs in. Everything goes into the player's own `Saved Games\ACE` folder; the game's
 * install folder is never touched.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_FILES } from "./assets.ts";
import { aceSavedGamesDir } from "./discovery.ts";
import { fetchWithRetry } from "./http.ts";
import { dataDir, dataDirPath } from "./paths.ts";

export const APP_NAME = "dailyportal";
const LOADER_REPO = "dreasgrech/ACEUIAppLoader";

export function appDir(aceDir = aceSavedGamesDir()): string {
  return join(aceDir, "mods", "uiresources", "ACEUIAppLoader", APP_NAME);
}

/** The loader finds apps through the game's video presets: this 0-byte marker is required. */
export function appMarkerPath(aceDir = aceSavedGamesDir()): string {
  return join(aceDir, "Video", `ACEUIAppLoader-${APP_NAME}.settingspreset`);
}

/** Write (or update) the in-game app and its empty marker. Keeps the bridge's own file. */
export async function installApp(
  aceDir = aceSavedGamesDir(),
): Promise<{ dir: string; version: string; updated: boolean }> {
  const dir = appDir(aceDir);
  mkdirSync(dir, { recursive: true });
  let updated = false;
  for (const [name, source] of Object.entries(APP_FILES)) {
    const bytes = new Uint8Array(await Bun.file(source).arrayBuffer());
    const target = join(dir, name);
    const same = existsSync(target) && Buffer.compare(readFileSync(target), Buffer.from(bytes)) === 0;
    if (!same) {
      writeFileSync(target, bytes);
      updated = true;
    }
  }
  // The loader finds apps through the game's video presets: a 0-byte marker is required.
  mkdirSync(join(aceDir, "Video"), { recursive: true });
  writeFileSync(appMarkerPath(aceDir), "");
  const version = JSON.parse(await Bun.file(APP_FILES["app.json"]).text()).version as string;
  return { dir, version, updated };
}

/** Remove only DailyPortal's own files; the App Loader may host other apps. */
export function uninstallApp(aceDir = aceSavedGamesDir()): { removed: string[]; loaderStillInstalled: boolean } {
  const removed: string[] = [];
  const dir = appDir(aceDir);
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  const marker = appMarkerPath(aceDir);
  if (existsSync(marker)) {
    rmSync(marker, { force: true });
    removed.push(marker);
  }
  return { removed, loaderStillInstalled: loaderInstalled(aceDir) };
}

export function loaderInstalled(aceDir = aceSavedGamesDir()): boolean {
  const mods = join(aceDir, "mods");
  return existsSync(mods) && readdirSync(mods).some((f) => /^ACEUIAppLoader.*\.kspkg$/i.test(f));
}

/** Other packaged mods; worth a note, since UI mods can compete for the same game files. */
export function otherPackages(aceDir = aceSavedGamesDir()): string[] {
  const mods = join(aceDir, "mods");
  if (!existsSync(mods)) return [];
  return readdirSync(mods).filter((f) => f.toLowerCase().endsWith(".kspkg") && !/^ACEUIAppLoader/i.test(f));
}

/** The game build from the newest game log, e.g. "0.9.1+release.6". */
export function detectGameBuild(aceDir = aceSavedGamesDir()): string | null {
  const logs = join(aceDir, "Logs");
  if (!existsSync(logs)) return null;
  const newest = readdirSync(logs)
    .filter((f) => /^log-.*\.txt$/.test(f))
    .map((f) => ({ f, t: statSync(join(logs, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of newest.slice(0, 5)) {
    // The version line is near the top; no need to read a 400 MB log in full.
    const head = readFileSync(join(logs, f))
      .subarray(0, 64 * 1024)
      .toString("utf-8");
    const match = head.match(/version (\d+\.\d+\.\d+\+release\.\d+)/);
    if (match) return match[1];
  }
  return null;
}

export interface LoaderRelease {
  tag: string;
  asset: string;
  url: string;
  size: number;
  gameBuild: string;
  /** GitHub's published SHA-256 for the asset (`sha256:` prefix removed), when present. */
  sha256?: string;
}

/** The App Loader release built for `gameBuild` (its zips are named after the game build). */
export async function findLoaderRelease(gameBuild: string): Promise<LoaderRelease | null> {
  const res = await fetch(`https://api.github.com/repos/${LOADER_REPO}/releases?per_page=30`, {
    headers: { "User-Agent": "ace-daily-portal", Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const releases = (await res.json()) as Array<{
    tag_name: string;
    draft: boolean;
    prerelease: boolean;
    assets: Array<{ name: string; browser_download_url: string; size: number; digest?: string | null }>;
  }>;
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    const asset = release.assets.find((a) => a.name.endsWith(`-${gameBuild}.zip`) && !a.name.includes("-alternate"));
    if (asset) {
      return {
        tag: release.tag_name,
        asset: asset.name,
        url: asset.browser_download_url,
        size: asset.size,
        gameBuild,
        sha256: asset.digest?.replace(/^sha256:/i, "") || undefined,
      };
    }
  }
  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/**
 * Check the downloaded zip before unpacking it. GitHub publishes an asset digest; when it
 * is missing (older releases) the size is still checked. Returns an error, or null when OK.
 */
export function verifyLoaderDownload(release: LoaderRelease, bytes: Uint8Array): string | null {
  if (Number.isFinite(release.size) && release.size > 0 && bytes.length !== release.size) {
    return `the App Loader download is ${bytes.length} bytes, expected ${release.size}`;
  }
  if (release.sha256 && sha256Hex(bytes) !== release.sha256.toLowerCase()) {
    return "the App Loader download does not match the release checksum";
  }
  return null;
}

/** What the companion installed, for doctor, diagnostics and the compatibility matrix. */
export interface LoaderMeta {
  tag: string;
  asset: string;
  sha256?: string;
  gameBuild: string;
  installedAt: string;
  verified: "sha256" | "size";
}

export function loaderMetaPath(dir = dataDirPath()): string {
  return join(dir, "loader.json");
}

/** A missing or unreadable file is normal (a loader installed by hand predates the file). */
export function readLoaderMeta(file?: string): LoaderMeta | null {
  try {
    const doc = JSON.parse(readFileSync(file ?? loaderMetaPath(), "utf-8")) as Partial<LoaderMeta>;
    if (
      typeof doc.tag !== "string" ||
      typeof doc.asset !== "string" ||
      typeof doc.gameBuild !== "string" ||
      typeof doc.installedAt !== "string" ||
      (doc.verified !== "sha256" && doc.verified !== "size")
    ) {
      return null;
    }
    return {
      tag: doc.tag,
      asset: doc.asset,
      sha256: typeof doc.sha256 === "string" ? doc.sha256 : undefined,
      gameBuild: doc.gameBuild,
      installedAt: doc.installedAt,
      verified: doc.verified,
    };
  } catch {
    return null;
  }
}

/** Record the installed loader release; never throws, so a read-only data folder cannot block an install. */
export function writeLoaderMeta(release: LoaderRelease, dir?: string): LoaderMeta {
  const meta: LoaderMeta = {
    tag: release.tag,
    asset: release.asset,
    sha256: release.sha256,
    gameBuild: release.gameBuild,
    installedAt: new Date().toISOString(),
    verified: release.sha256 ? "sha256" : "size",
  };
  try {
    const target = dir ?? dataDir();
    mkdirSync(target, { recursive: true });
    writeFileSync(loaderMetaPath(target), JSON.stringify(meta, null, 2), { mode: 0o600 });
  } catch {
    // metadata is a convenience for support; the install itself already succeeded
  }
  return meta;
}

/** Reject absolute paths, drive letters and `..` in a release zip before extracting it. */
export function isSafeZipEntry(entry: string): boolean {
  const normalized = entry.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) return false;
  return !normalized.split("/").includes("..");
}

/** Download a loader release and merge its `mods` folder into Saved Games\ACE. */
export async function installLoader(release: LoaderRelease, aceDir = aceSavedGamesDir()): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "ace-daily-portal-loader-"));
  try {
    const zip = join(work, "loader.zip");
    const res = await fetchWithRetry(
      release.url,
      { headers: { "User-Agent": "ace-daily-portal" } },
      { attempts: 3, timeoutMs: 60_000 },
    );
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const problem = verifyLoaderDownload(release, bytes);
    if (problem) throw new Error(problem);
    await Bun.write(zip, bytes);

    // tar.exe ships with Windows 10 and later and reads zip files.
    const list = Bun.spawnSync(["tar", "-tf", zip], { stdout: "pipe", stderr: "pipe" });
    if (list.exitCode !== 0) throw new Error(`could not read the zip: ${list.stderr.toString().trim()}`);
    const unsafe = list.stdout
      .toString()
      .split(/\r?\n/)
      .filter(Boolean)
      .find((entry) => !isSafeZipEntry(entry));
    if (unsafe) throw new Error(`the release zip contains an unsafe path: ${unsafe}`);

    const out = join(work, "x");
    mkdirSync(out);
    const tar = Bun.spawnSync(["tar", "-xf", zip, "-C", out], { stdout: "ignore", stderr: "pipe" });
    if (tar.exitCode !== 0) throw new Error(`could not unpack the zip: ${tar.stderr.toString().trim()}`);

    const pkg = join(out, "mods", "ACEUIAppLoader.kspkg");
    if (!existsSync(pkg)) throw new Error("the release zip does not contain mods\\ACEUIAppLoader.kspkg");
    mkdirSync(join(aceDir, "mods", "uiresources", "ACEUIAppLoader"), { recursive: true });
    copyFileSync(pkg, join(aceDir, "mods", "ACEUIAppLoader.kspkg"));
    writeLoaderMeta(release);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
