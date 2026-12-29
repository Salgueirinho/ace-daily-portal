import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetUrl, checksumFor, download, installUpdate, sha256 } from "../src/server/self-update.ts";

const dirs: string[] = [];
const dir = () => {
  const path = mkdtempSync(join(tmpdir(), "dp-update-"));
  dirs.push(path);
  return path;
};
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

const INFO = {
  current: "1.0.0",
  latest: "1.2.0",
  url: "https://github.com/Salgueirinho/ace-daily-portal/releases/tag/v1.2.0",
};

function releaseFetch(exe: Uint8Array, sums: string, status = 200) {
  return async (input: string | URL | Request) => {
    const url = String(input);
    if (status !== 200) return new Response("", { status });
    if (url.endsWith("SHA256SUMS.txt")) return new Response(sums);
    if (url.endsWith("DailyPortal.exe")) return new Response(Buffer.from(exe));
    return new Response("", { status: 404 });
  };
}

describe("update files", () => {
  test("only our release's files are addressed", () => {
    expect(assetUrl("1.2.0", "DailyPortal.exe")).toBe(
      "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v1.2.0/DailyPortal.exe",
    );
    for (const latest of ["../x", "1.2", "1.2.0/../../x", "https://evil.example"]) {
      expect(() => assetUrl(latest, "DailyPortal.exe")).toThrow();
    }
  });

  test("reads a checksum from SHA256SUMS.txt, whichever line endings and case", () => {
    const hash = "A".repeat(64);
    expect(checksumFor(`${hash}  DailyPortal.exe\r\n`, "DailyPortal.exe")).toBe(hash.toLowerCase());
    expect(checksumFor(`${hash.toLowerCase()} *DailyPortal.exe\n`, "DailyPortal.exe")).toBe(hash.toLowerCase());
    expect(checksumFor(`${hash}  other.exe\n`, "DailyPortal.exe")).toBeNull();
    expect(checksumFor("nonsense\n", "DailyPortal.exe")).toBeNull();
  });
});

describe("installUpdate", () => {
  test("downloads, checks the checksum and puts the new exe in place", async () => {
    const exe = new TextEncoder().encode("new version");
    const sums = `${sha256(exe)}  DailyPortal.exe\n`;
    const target = join(dir(), "DailyPortal.exe");
    writeFileSync(target, "old version");

    expect(await installUpdate(INFO, target, releaseFetch(exe, sums))).toEqual({ deferred: false });
    expect(readFileSync(target, "utf-8")).toBe("new version");
  });

  test("accepts an exe of a real build's size", async () => {
    const exe = new Uint8Array(120 * 1024 * 1024);
    const target = join(dir(), "DailyPortal.exe");
    await installUpdate(INFO, target, releaseFetch(exe, `${sha256(exe)}  DailyPortal.exe\n`));
    expect(statSync(target).size).toBe(exe.length);
  });

  test("leaves the installed exe alone when the download does not match", async () => {
    const exe = new TextEncoder().encode("tampered");
    const sums = `${sha256(new TextEncoder().encode("the real one"))}  DailyPortal.exe\n`;
    const target = join(dir(), "DailyPortal.exe");
    writeFileSync(target, "old version");

    await expect(installUpdate(INFO, target, releaseFetch(exe, sums))).rejects.toThrow("did not match");
    expect(readFileSync(target, "utf-8")).toBe("old version");
  });

  test("refuses a release without a checksum or one that cannot be downloaded", async () => {
    const target = join(dir(), "DailyPortal.exe");
    writeFileSync(target, "old version");
    await expect(installUpdate(INFO, target, releaseFetch(new Uint8Array(), "x  other.exe\n"))).rejects.toThrow(
      "no checksum",
    );
    await expect(installUpdate(INFO, target, releaseFetch(new Uint8Array(), "", 404))).rejects.toThrow(
      "not on GitHub yet",
    );
    expect(readFileSync(target, "utf-8")).toBe("old version");
  });
});

describe("download", () => {
  /** Sends `chunks` pieces of 10 bytes, one every `everyMs`, and then ends or goes quiet. */
  const slow =
    (chunks: number, everyMs: number, ends = true) =>
    async () =>
      new Response(
        new ReadableStream({
          async start(controller) {
            for (let i = 0; i < chunks; i++) {
              await Bun.sleep(everyMs);
              controller.enqueue(new Uint8Array(10));
            }
            if (ends) controller.close();
          },
        }),
      );

  test("a slow download that keeps going is not cut off", async () => {
    expect((await download("https://x.test", 1000, slow(8, 50), 200)).length).toBe(80);
  });

  test("one that stops, or never answers, is given up on", async () => {
    await expect(download("https://x.test", 1000, slow(2, 5, false), 100)).rejects.toThrow("stopped");
    await expect(download("https://x.test", 1000, () => new Promise(() => {}), 50)).rejects.toThrow("stopped");
  });

  test("reports how far it is when the size is known", async () => {
    const seen: number[] = [];
    const known = async () => new Response((await slow(4, 1)()).body, { headers: { "content-length": "40" } });
    await download("https://x.test", 1000, known, 1000, (percent) => seen.push(percent));
    expect(seen.at(-1)).toBe(100);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    await download("https://x.test", 1000, slow(2, 1), 1000, () => seen.push(-1));
    expect(seen).not.toContain(-1);
  });

  test("a release whose files are not there yet says so", async () => {
    const missing = async () => new Response("", { status: 404 });
    await expect(download("https://x.test", 1000, missing)).rejects.toThrow("not on GitHub yet");
  });

  test("stops as soon as the limit is passed", async () => {
    await expect(download("https://x.test", 25, slow(5, 1, false), 1000)).rejects.toThrow("larger than expected");
  });
});
