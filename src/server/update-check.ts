/**
 * "Is there a newer DailyPortal?" -- a best-effort check against this project's GitHub
 * releases. Nothing here is required for the portal to work: offline, rate-limited or
 * release-less repositories all just report "unknown".
 *
 * `ACE_DAILY_PORTAL_UPDATE_CHECK=off` disables the check entirely (tests, offline setups).
 */
import pkg from "../../package.json";

export const UPDATE_REPO = "Salgueirinho/ace-daily-portal";
export const RELEASES_URL = `https://github.com/${UPDATE_REPO}/releases/latest`;
export const LATEST_RELEASE_API = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;

/** One network check per session is plenty; the server is long-lived. */
export const UPDATE_CACHE_MS = 6 * 60 * 60 * 1000;

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseInfo {
  version: string;
  url: string;
  name: string;
  publishedAt: string;
  assets: ReleaseAsset[];
}

/** One release asset by exact name (the updater downloads these by name). */
export function releaseAsset(release: ReleaseInfo, name: string): ReleaseAsset | null {
  return release.assets.find((asset) => asset.name === name) ?? null;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  url: string;
  checkedAt: number;
}

export function currentVersion(): string {
  return pkg.version;
}

/**
 * What the repository carries. A release build gets its version from the tag
 * (`release:stamp`), so anything still on this was built from source: it is not older than a
 * release, and never replaces itself with one.
 */
export const DEV_VERSION = "0.0.0";

export function isDevVersion(version = currentVersion()): boolean {
  return version === DEV_VERSION;
}

export function versionLabel(version = currentVersion()): string {
  return isDevVersion(version) ? `${version} (development build)` : version;
}

/** "v0.7.0", "0.7" or "release-0.7.0" -> [0, 7, 0]. */
export function parseVersion(value: string): [number, number, number] | null {
  const match = String(value)
    .trim()
    .match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] || "0")];
}

/** 1 when `a` is newer, -1 when older, 0 when equal or unparseable. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function assetsFromJson(value: unknown): ReleaseAsset[] {
  if (!Array.isArray(value)) return [];
  const assets: ReleaseAsset[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const name = text(item.name);
    const url = text(item.browser_download_url);
    if (!name || !url) continue;
    assets.push({ name, url, size: typeof item.size === "number" ? item.size : 0 });
  }
  return assets;
}

/** Map GitHub's release JSON to the small shape the portal needs. */
export function releaseFromJson(json: unknown): ReleaseInfo | null {
  if (!json || typeof json !== "object") return null;
  const release = json as Record<string, unknown>;
  if (release.draft === true || release.prerelease === true) return null;
  const version = parseVersion(text(release.tag_name));
  if (!version) return null;
  const url = text(release.html_url) || RELEASES_URL;
  const name = text(release.name) || `v${version.join(".")}`;
  return {
    version: version.join("."),
    url,
    name,
    publishedAt: text(release.published_at),
    assets: assetsFromJson(release.assets),
  };
}

export function updateFromRelease(
  release: ReleaseInfo,
  current = currentVersion(),
  checkedAt = Date.now(),
): UpdateInfo {
  return {
    current,
    latest: release.version,
    available: !isDevVersion(current) && compareVersions(release.version, current) > 0,
    url: release.url,
    checkedAt,
  };
}

export function updateCheckEnabled(): boolean {
  return process.env.ACE_DAILY_PORTAL_UPDATE_CHECK !== "off";
}

let cache: { at: number; info: UpdateInfo; release: ReleaseInfo } | null = null;

/** The release behind the last successful check (the updater needs its asset URLs). */
export function cachedRelease(): ReleaseInfo | null {
  return cache ? cache.release : null;
}

export interface CheckForUpdateOptions {
  force?: boolean;
  current?: string;
  timeoutMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

/** Cached release check. Returns null when the answer is unknown (offline, no releases). */
export async function checkForUpdate(options: CheckForUpdateOptions = {}): Promise<UpdateInfo | null> {
  if (!updateCheckEnabled()) return null;
  const now = options.now ? options.now() : Date.now();
  if (!options.force && cache && now - cache.at < UPDATE_CACHE_MS) return cache.info;

  const fetchImpl = options.fetchImpl || fetch;
  try {
    const response = await fetchImpl(LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ace-daily-portal" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    });
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
    const release = releaseFromJson(await response.json());
    if (!release) throw new Error("No published release");
    const info = updateFromRelease(release, options.current ?? currentVersion(), now);
    cache = { at: now, info, release };
    return info;
  } catch {
    // Keep a previous answer (it is only a version number) instead of hiding it on a blip.
    return cache ? cache.info : null;
  }
}

/** Drop the cached answer; used by tests and by a manual "check now". */
export function resetUpdateCache(): void {
  cache = null;
}
