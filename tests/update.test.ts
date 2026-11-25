import { afterEach, describe, expect, test } from "bun:test";
import {
  checkForUpdate,
  compareVersions,
  parseVersion,
  releaseAsset,
  releaseFromJson,
  resetUpdateCache,
  updateCheckEnabled,
  updateFromRelease,
} from "../src/server/update-check.ts";

const saved = process.env.ACE_DAILY_PORTAL_UPDATE_CHECK;

afterEach(() => {
  resetUpdateCache();
  if (saved === undefined) delete process.env.ACE_DAILY_PORTAL_UPDATE_CHECK;
  else process.env.ACE_DAILY_PORTAL_UPDATE_CHECK = saved;
});

function respond(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

const RELEASE = {
  tag_name: "v9.9.9",
  html_url: "https://github.com/Salgueirinho/ace-daily-portal/releases/tag/v9.9.9",
  name: "Nine point nine",
  published_at: "2026-12-01T00:00:00Z",
  assets: [
    {
      name: "DailyPortal.exe",
      browser_download_url: "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9/DailyPortal.exe",
      size: 1234,
    },
    {
      name: "SHA256SUMS.txt",
      browser_download_url: "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9/SHA256SUMS.txt",
      size: 120,
    },
  ],
};

describe("versions", () => {
  test("parses common tag shapes", () => {
    expect(parseVersion("v0.7.0")).toEqual([0, 7, 0]);
    expect(parseVersion("0.7")).toEqual([0, 7, 0]);
    expect(parseVersion("release-1.10.2-beta.1")).toEqual([1, 10, 2]);
    expect(parseVersion("nightly")).toBeNull();
  });

  test("compares numerically, not as strings", () => {
    expect(compareVersions("0.7.0", "0.6.0")).toBe(1);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("v0.6.0", "0.6.0")).toBe(0);
    expect(compareVersions("0.6.0", "0.7.0")).toBe(-1);
    expect(compareVersions("junk", "0.7.0")).toBe(0);
  });
});

describe("release mapping", () => {
  test("maps a normal release", () => {
    expect(releaseFromJson(RELEASE)).toEqual({
      version: "9.9.9",
      url: RELEASE.html_url,
      name: "Nine point nine",
      publishedAt: RELEASE.published_at,
      assets: [
        {
          name: "DailyPortal.exe",
          url: "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9/DailyPortal.exe",
          size: 1234,
        },
        {
          name: "SHA256SUMS.txt",
          url: "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9/SHA256SUMS.txt",
          size: 120,
        },
      ],
    });
  });

  test("picks the exe and the checksum list by name", () => {
    const release = releaseFromJson(RELEASE)!;
    expect(releaseAsset(release, "DailyPortal.exe")?.size).toBe(1234);
    expect(releaseAsset(release, "SHA256SUMS.txt")?.url).toContain("SHA256SUMS.txt");
    expect(releaseAsset(release, "nope")).toBeNull();
  });

  test("drops malformed assets", () => {
    const release = releaseFromJson({
      tag_name: "v1.0.0",
      assets: [
        null,
        { name: "DailyPortal.exe" },
        { name: "", browser_download_url: "https://x" },
        { name: "a", browser_download_url: "https://x", size: "big" },
      ],
    })!;
    expect(release.assets).toEqual([{ name: "a", url: "https://x", size: 0 }]);
  });

  test("ignores drafts, prereleases and untagged entries", () => {
    expect(releaseFromJson({ ...RELEASE, draft: true })).toBeNull();
    expect(releaseFromJson({ ...RELEASE, prerelease: true })).toBeNull();
    expect(releaseFromJson({ name: "no tag" })).toBeNull();
    expect(releaseFromJson(null)).toBeNull();
    expect(releaseFromJson("nope")).toBeNull();
  });

  test("falls back to the releases page and a generated name", () => {
    const release = releaseFromJson({ tag_name: "v1.2.3" })!;
    expect(release.url).toBe("https://github.com/Salgueirinho/ace-daily-portal/releases/latest");
    expect(release.name).toBe("v1.2.3");
    expect(release.publishedAt).toBe("");
  });

  test("flags only newer releases", () => {
    const release = releaseFromJson(RELEASE)!;
    expect(updateFromRelease(release, "0.6.0", 123).available).toBe(true);
    expect(updateFromRelease(release, "9.9.9", 123).available).toBe(false);
    expect(updateFromRelease(release, "10.0.0", 123).available).toBe(false);
    expect(updateFromRelease(release, "0.6.0", 123).current).toBe("0.6.0");
  });
});

describe("checkForUpdate", () => {
  test("reports an available update and caches it", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify(RELEASE), { status: 200 });
    }) as unknown as typeof fetch;

    const first = await checkForUpdate({ fetchImpl, current: "0.6.0", now: () => 1000 });
    expect(first).toEqual({
      current: "0.6.0",
      latest: "9.9.9",
      available: true,
      url: RELEASE.html_url,
      checkedAt: 1000,
    });

    const cached = await checkForUpdate({ fetchImpl, current: "0.6.0", now: () => 2000 });
    expect(cached).toEqual(first);
    expect(calls).toBe(1);

    // force skips the cache
    await checkForUpdate({ fetchImpl, current: "0.6.0", now: () => 3000, force: true });
    expect(calls).toBe(2);
  });

  test("returns null when GitHub has no answer, without caching the failure", async () => {
    expect(await checkForUpdate({ fetchImpl: respond({ message: "Not Found" }, 404), current: "0.6.0" })).toBeNull();
    expect(await checkForUpdate({ fetchImpl: respond({}, 500), current: "0.6.0" })).toBeNull();
    expect(await checkForUpdate({ fetchImpl: respond({ tag_name: "nightly" }), current: "0.6.0" })).toBeNull();

    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await checkForUpdate({ fetchImpl: failing, current: "0.6.0" })).toBeNull();
  });

  test("keeps the last good answer when a forced check fails", async () => {
    const good = await checkForUpdate({ fetchImpl: respond(RELEASE), current: "0.6.0" });
    expect(good?.latest).toBe("9.9.9");
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const forced = await checkForUpdate({ fetchImpl: failing, current: "0.6.0", force: true });
    expect(forced?.latest).toBe("9.9.9");
  });

  test("is disabled by the environment switch", async () => {
    process.env.ACE_DAILY_PORTAL_UPDATE_CHECK = "off";
    expect(updateCheckEnabled()).toBe(false);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await checkForUpdate({ fetchImpl, current: "0.6.0" })).toBeNull();
    expect(calls).toBe(0);
  });
});
