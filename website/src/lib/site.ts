export const REPO = "https://github.com/Salgueirinho/ace-daily-portal";
/** GitHub sends these to the newest release, so they stay right between site builds. */
export const DOWNLOAD = `${REPO}/releases/latest/download/DailyPortal.exe`;
export const CHECKSUMS = `${REPO}/releases/latest/download/SHA256SUMS.txt`;
export const LATEST = `${REPO}/releases/latest`;
export const NEW_ISSUE = `${REPO}/issues/new`;

/** A path inside the site, under the base it is served from. */
export const url = (path = "") => `${import.meta.env.BASE_URL.replace(/\/$/, "")}/${path}`;

export interface Release {
  version: string;
  size: string;
}

async function load(): Promise<Release | null> {
  try {
    const token = process.env.GITHUB_TOKEN;
    const res = await fetch("https://api.github.com/repos/Salgueirinho/ace-daily-portal/releases/latest", {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ace-daily-portal",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const data = await res.json();
    const exe = data.assets.find((a: { name: string }) => a.name === "DailyPortal.exe");
    if (!exe) throw new Error("the release has no DailyPortal.exe yet");
    return { version: data.tag_name.replace(/^v/, ""), size: `${Math.round(exe.size / 1048576)} MB` };
  } catch (err) {
    // The download link works without it, so only the version and size are left out.
    console.warn(`[site] latest release not read: ${err}`);
    return null;
  }
}

let cached: Promise<Release | null> | undefined;
/** The newest release, asked for once per build. */
export const latestRelease = () => (cached ??= load());
