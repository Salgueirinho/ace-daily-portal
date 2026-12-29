/**
 * The companion's version and the "is there a newer release?" check.
 *
 * package.json stays on 0.0.0 in the repository; the release workflow stamps the tag's version
 * before building. A development build (0.0.0) is never told about updates. There is no
 * automatic update: the panel and a desktop notification point the player at the tray icon, which
 * installs it on a click (see self-update.ts).
 */
import pkg from "../../package.json";

export const VERSION: string = pkg.version;
export const DEV_VERSION = "0.0.0";
export const REPO = "Salgueirinho/ace-daily-portal";
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const CHECK_EVERY_MS = 6 * 60 * 60_000;

export interface UpdateInfo {
  current: string;
  latest: string;
  url: string;
}

/** The release page GitHub named, if it is one of ours: Windows opens this address. */
export function releaseUrl(url: string | undefined): string {
  return url?.startsWith(`https://github.com/${REPO}/releases/`) ? url : RELEASES_URL;
}

/** -1, 0 or 1; "v1.2.3" and "1.2.3" compare equal, pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .replace(/^v/, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((n) => Number(n) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

let cached: { at: number; info: UpdateInfo | null } | null = null;

/** The update found by the last check, without asking GitHub. */
export function knownUpdate(): UpdateInfo | null {
  return cached?.info ?? null;
}

/** A newer published release, or null (none, a development build, offline, or switched off). */
export async function checkForUpdate(now = Date.now()): Promise<UpdateInfo | null> {
  if (VERSION === DEV_VERSION || process.env.ACE_DAILY_PORTAL_UPDATE_CHECK === "off") return null;
  if (cached && now - cached.at < CHECK_EVERY_MS) return cached.info;
  return (await askGitHub(now)).info;
}

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface UpdateCheck {
  /** False when GitHub could not be asked; `info` may still hold an earlier answer. */
  checked: boolean;
  info: UpdateInfo | null;
  /** Why the check failed, when `checked` is false. */
  reason?: "rate-limited" | "unreachable";
}

/** The player asked: always looks, and tells "up to date" from "could not check". */
export async function checkForUpdateNow(now = Date.now(), fetchImpl: Fetcher = fetch): Promise<UpdateCheck> {
  return askGitHub(now, fetchImpl);
}

async function askGitHub(now: number, fetchImpl: Fetcher = fetch): Promise<UpdateCheck> {
  let checked = false;
  let reason: UpdateCheck["reason"];
  let info: UpdateInfo | null = null;
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ace-daily-portal" },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const release = (await response.json()) as { tag_name?: string; html_url?: string };
      // Only once the whole answer is in: half of one says nothing about the latest version.
      checked = true;
      if (release.tag_name && compareVersions(release.tag_name, VERSION) > 0) {
        info = { current: VERSION, latest: release.tag_name.replace(/^v/, ""), url: releaseUrl(release.html_url) };
      }
    } else {
      reason = response.status === 403 || response.status === 429 ? "rate-limited" : "unreachable";
    }
  } catch {
    // offline: try again next time
    reason = "unreachable";
  }
  // A failed check does not forget an update already found.
  if (!checked) info = cached?.info ?? null;
  cached = { at: now, info };
  return checked ? { checked, info } : { checked, info, reason: reason ?? "unreachable" };
}
