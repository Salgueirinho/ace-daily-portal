import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acevoUrl } from "../src/server/acevo.ts";
import { loadSession, saveSession } from "../src/server/auth.ts";
import { hostAllowed, protect, readLimitedBody, sameSite } from "../src/server/request-guard.ts";
import { replaceExe } from "../src/server/setup.ts";
import { RELEASES_URL, releaseUrl } from "../src/server/version.ts";

const dirs: string[] = [];
const dir = () => {
  const path = mkdtempSync(join(tmpdir(), "dp-security-"));
  dirs.push(path);
  return path;
};
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 10 });
});

describe("the local server", () => {
  test("answers only to its own address", () => {
    expect(hostAllowed("127.0.0.1:41920", 41920)).toBe(true);
    expect(hostAllowed("localhost:41920", 41920)).toBe(true);
    for (const host of [null, "", "evil.example:41920", "127.0.0.1:1", "127.0.0.1.evil.example:41920"]) {
      expect(hostAllowed(host, 41920)).toBe(false);
    }
  });

  test("cannot be framed", () => {
    const { headers } = protect(new Response("x"));
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
  });

  test("refuses requests made by other sites, reads included", () => {
    const P = 41920;
    expect(sameSite(new Headers(), P)).toBe(true);
    for (const header of [{ origin: "http://127.0.0.1:41920" }, { origin: "http://localhost:41920" }]) {
      expect(sameSite(new Headers(header), P)).toBe(true);
    }
    const foreign: Record<string, string>[] = [
      { origin: "https://evil.example" },
      { origin: "http://127.0.0.1:41921" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
    ];
    for (const header of foreign) {
      expect(sameSite(new Headers(header), P)).toBe(false);
    }
    expect(sameSite(new Headers({ "sec-fetch-site": "same-origin" }), P)).toBe(true);
    expect(sameSite(new Headers({ "sec-fetch-site": "none" }), P)).toBe(true);
  });

  test("refuses a body larger than the limit, counting bytes", async () => {
    const post = (body: string, headers?: Record<string, string>) =>
      new Request("http://127.0.0.1:41920/x", { method: "POST", body, headers });
    expect(await readLimitedBody(post("hello"), 5)).toBe("hello");
    expect(await readLimitedBody(post("hello!"), 5)).toBeNull();
    // "ç" is two bytes in UTF-8.
    expect(await readLimitedBody(post("ççç"), 5)).toBeNull();
    expect(await readLimitedBody(post("x", { "content-length": "999" }), 100)).toBeNull();
  });
});

describe("links", () => {
  test("acevo.gg requests stay on acevo.gg", () => {
    expect(acevoUrl("/events/1?page=2")).toBe("https://acevo.gg/events/1?page=2");
    expect(acevoUrl("https://acevo.gg/events/1")).toBe("https://acevo.gg/events/1");
    for (const path of ["//evil.example/x", "https://evil.example/", "http://acevo.gg/", "\\\\evil.example\\x"]) {
      expect(() => acevoUrl(path)).toThrow();
    }
    // Glued to the address, these would name another host.
    expect(new URL(acevoUrl(".evil.example/x")).host).toBe("acevo.gg");
    expect(new URL(acevoUrl("@evil.example/x")).host).toBe("acevo.gg");
  });

  test("an update link that is not our release page is replaced", () => {
    const ours = "https://github.com/Salgueirinho/ace-daily-portal/releases/tag/v1.2.0";
    expect(releaseUrl(ours)).toBe(ours);
    for (const url of [undefined, "https://evil.example/", "file:///C:/x.exe"]) {
      expect(releaseUrl(url)).toBe(RELEASES_URL);
    }
  });
});

describe("session.json", () => {
  const cookies = "_dino_session=secret; name=çã";

  test("comes back as it was saved", () => {
    const file = join(dir(), "session.json");
    saveSession({ authenticated: true, cookies, verifiedAt: "2026-12-28T00:00:00Z" }, file);
    expect(loadSession(file)).toEqual({ authenticated: true, cookies, verifiedAt: "2026-12-28T00:00:00Z" });
    if (process.platform === "win32") expect(readFileSync(file, "utf-8")).not.toContain("secret");
  });

  test.if(process.platform === "win32")("a plain-text file is encrypted when read, and stays signed in", () => {
    const file = join(dir(), "session.json");
    writeFileSync(file, JSON.stringify({ authenticated: true, cookies }));
    expect(loadSession(file).cookies).toBe(cookies);
    expect(readFileSync(file, "utf-8")).not.toContain("secret");
    expect(loadSession(file)).toEqual({ authenticated: true, cookies });
  });

  test.if(process.platform === "win32")("cookies that cannot be encrypted stay in memory only", () => {
    const file = join(dir(), "session.json");
    saveSession({ authenticated: true, cookies }, file, () => null);
    expect(loadSession(file)).toEqual({ authenticated: true, cookies });
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ authenticated: false, expired: true });
    saveSession({ authenticated: false }, file);
    expect(loadSession(file)).toEqual({ authenticated: false });
  });

  test.if(process.platform === "win32")("one that cannot be decrypted asks for a new sign-in", () => {
    const file = join(dir(), "session.json");
    writeFileSync(file, JSON.stringify({ authenticated: true, protectedCookies: "bm90IG91cnM=" }));
    expect(loadSession(file)).toEqual({ authenticated: false, expired: true });
  });
});

describe.if(process.platform === "win32")("replaceExe", () => {
  test("replaces an exe that is running", async () => {
    const at = dir();
    const target = join(at, "app.exe");
    const source = join(at, "new.exe");
    copyFileSync("C:\\Windows\\System32\\PING.EXE", target);
    writeFileSync(source, "new version");
    const running = Bun.spawn([target, "-n", "30", "127.0.0.1"], { stdout: "ignore" });
    try {
      await Bun.sleep(300);
      expect(replaceExe(source, target)).toBe(true);
      expect(readFileSync(target, "utf-8")).toBe("new version");
      expect(running.exitCode).toBeNull();
      // Again while the old one still runs: nothing in the way this time.
      expect(replaceExe(source, target)).toBe(false);
    } finally {
      running.kill();
      await running.exited;
    }
    expect(replaceExe(source, target)).toBe(false);
    expect(existsSync(`${target}.old`)).toBe(false);
  });
});
