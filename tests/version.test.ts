import { expect, test } from "bun:test";
import { newerVersion } from "../src/server/setup.ts";
import { checkForUpdateNow, compareVersions, knownUpdate } from "../src/server/version.ts";

test("compareVersions orders releases and ignores the v and suffixes", () => {
  expect(compareVersions("v0.3.0", "0.2.9")).toBe(1);
  expect(compareVersions("0.2.0", "v0.2.0")).toBe(0);
  expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
  expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBe(0);
});

test("checkForUpdateNow tells a newer release, up to date, and why a check failed", async () => {
  const release = (tag: string) =>
    new Response(JSON.stringify({ tag_name: tag, html_url: `https://evil.example/${tag}` }), { status: 200 });

  const found = await checkForUpdateNow(1000, async () => release("v9.9.9"));
  expect(found).toMatchObject({ checked: true, info: { latest: "9.9.9" } });
  // A link from GitHub that is not our release page is replaced.
  expect(found.info?.url).toStartWith("https://github.com/Salgueirinho/ace-daily-portal/releases/latest");
  expect(knownUpdate()?.latest).toBe("9.9.9");

  // A rate limit is named, and the update already found is not forgotten.
  const limited = await checkForUpdateNow(2000, async () => new Response("", { status: 403 }));
  expect(limited).toMatchObject({ checked: false, reason: "rate-limited", info: { latest: "9.9.9" } });

  const offline = await checkForUpdateNow(3000, async () => {
    throw new Error("offline");
  });
  expect(offline).toMatchObject({ checked: false, reason: "unreachable", info: { latest: "9.9.9" } });

  // VERSION is the development 0.0.0 here, so the same version is "up to date".
  const current = await checkForUpdateNow(4000, async () => release("v0.0.0"));
  expect(current).toEqual({ checked: true, info: null });
  expect(knownUpdate()).toBeNull();
});

test("newerVersion reads an exe's --version output, and only names a newer one", () => {
  expect(newerVersion("ACE Daily Portal 1.3.0\r\n", "1.2.0")).toBe("1.3.0");
  expect(newerVersion("ACE Daily Portal 1.2.0\r\n", "1.2.0")).toBeNull();
  expect(newerVersion("ACE Daily Portal 1.1.9\r\n", "1.2.0")).toBeNull();
  expect(newerVersion("", "1.2.0")).toBeNull();
});
