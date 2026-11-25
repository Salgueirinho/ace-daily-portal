import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyOnStartup,
  autoUpdateSupported,
  clearStaged,
  installOnQuit,
  installScript,
  parseChecksums,
  readStaged,
  sha256Hex,
  stagedFile,
  stagedVersion,
  stageFromRelease,
  updateDir,
} from "../src/server/update-apply.ts";
import type { ReleaseInfo } from "../src/server/update-check.ts";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dp-update-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const EXE_URL = "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9/DailyPortal.exe";
const SUMS_URL = "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9/SHA256SUMS.txt";

function release(overrides: Partial<ReleaseInfo> = {}): ReleaseInfo {
  return {
    version: "9.9.9",
    url: "https://github.com/Salgueirinho/ace-daily-portal/releases/tag/v9.9.9",
    name: "Nine point nine",
    publishedAt: "2026-12-01T00:00:00Z",
    assets: [
      { name: "DailyPortal.exe", url: EXE_URL, size: 8 },
      { name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 },
    ],
    ...overrides,
  };
}

const BYTES = new TextEncoder().encode("fake-exe");
const HASH = sha256Hex(BYTES);

function updaterFetch(options: { sums?: string; exe?: Uint8Array; status?: number } = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const status = options.status ?? 200;
    if (url === SUMS_URL) {
      return new Response(options.sums ?? `${HASH}  DailyPortal.exe\n`, { status });
    }
    if (url === EXE_URL) {
      const body = (options.exe ?? BYTES) as unknown as BodyInit;
      return new Response(body, {
        status,
        headers: { "content-length": String((options.exe ?? BYTES).length) },
      });
    }
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
}

describe("checksums", () => {
  test("reads the sha256sum formats GitHub publishes", () => {
    const text = [
      `${HASH}  DailyPortal.exe`,
      `${"b".repeat(64)} *ACEUIAppLoader-dailyportal.zip`,
      "",
      "not a checksum",
    ].join("\r\n");
    expect(parseChecksums(text)).toEqual({
      "DailyPortal.exe": HASH,
      "ACEUIAppLoader-dailyportal.zip": "b".repeat(64),
    });
  });

  test("hashes known bytes", () => {
    expect(sha256Hex(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(HASH).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("stageFromRelease", () => {
  test("downloads, verifies and records the exe", async () => {
    const dir = tempDir();
    const staged = await stageFromRelease(release(), { dir, fetchImpl: updaterFetch(), now: () => 1234 });

    expect(staged).toEqual({ version: "9.9.9", sha256: HASH, file: stagedFile("9.9.9", dir), stagedAt: 1234 });
    expect(readFileSync(staged.file)).toEqual(Buffer.from(BYTES));
    expect(readStaged(dir)?.version).toBe("9.9.9");
    expect(stagedVersion(dir)).toBe("9.9.9");
  });

  test("refuses a download that does not match the published hash", async () => {
    const dir = tempDir();
    const wrong = `${"c".repeat(64)}  DailyPortal.exe\n`;
    await expect(stageFromRelease(release(), { dir, fetchImpl: updaterFetch({ sums: wrong }) })).rejects.toThrow(
      "checksum mismatch",
    );
    expect(readStaged(dir)).toBeNull();
    expect(existsSync(updateDir(dir))).toBe(false);
  });

  test("refuses a release without the exe or the checksum list", async () => {
    const dir = tempDir();
    await expect(
      stageFromRelease(release({ assets: [{ name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 }] }), {
        dir,
        fetchImpl: updaterFetch(),
      }),
    ).rejects.toThrow("no DailyPortal.exe");
    await expect(
      stageFromRelease(release({ assets: [{ name: "DailyPortal.exe", url: EXE_URL, size: 8 }] }), {
        dir,
        fetchImpl: updaterFetch(),
      }),
    ).rejects.toThrow("no SHA256SUMS.txt");
  });

  test("only downloads from GitHub", async () => {
    const dir = tempDir();
    const evil = release({
      assets: [
        { name: "DailyPortal.exe", url: "https://evil.example/DailyPortal.exe", size: 8 },
        { name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 },
      ],
    });
    await expect(stageFromRelease(evil, { dir, fetchImpl: updaterFetch() })).rejects.toThrow("refusing to download");
  });

  test("caps the download size", async () => {
    const dir = tempDir();
    await expect(stageFromRelease(release(), { dir, fetchImpl: updaterFetch(), maxBytes: 4 })).rejects.toThrow(
      "larger than 4 bytes",
    );
  });

  test("a state without its file is not an update", async () => {
    const dir = tempDir();
    mkdirSync(updateDir(dir), { recursive: true });
    writeFileSync(join(updateDir(dir), "update.json"), JSON.stringify({ version: "9.9.9", sha256: HASH, stagedAt: 1 }));
    expect(readStaged(dir)).toBeNull();

    writeFileSync(stagedFile("9.9.9", dir), "fake");
    expect(readStaged(dir)?.file).toBe(stagedFile("9.9.9", dir));
    clearStaged(dir);
    expect(readStaged(dir)).toBeNull();
    expect(existsSync(updateDir(dir))).toBe(true);
  });
});

describe("installing", () => {
  test("only the packaged Windows build self-updates", () => {
    expect(autoUpdateSupported("win32", true)).toBe(true);
    expect(autoUpdateSupported("win32", false)).toBe(false);
    expect(autoUpdateSupported("linux", true)).toBe(false);
    expect(autoUpdateSupported("darwin", true)).toBe(false);
  });

  test("the swap script waits for the pid, keeps a backup and relaunches", () => {
    const script = installScript({
      exePath: "C:\\Users\\me\\Downloads\\DailyPortal.exe",
      stagedFile: "C:\\Users\\me\\AppData\\Local\\ACE Daily Portal\\update\\DailyPortal-9.9.9.exe",
      pid: 4321,
      relaunch: true,
    });
    expect(script).toContain('set "EXE=C:\\Users\\me\\Downloads\\DailyPortal.exe"');
    expect(script).toContain('set "PID=4321"');
    expect(script).toContain('tasklist /FI "PID eq %PID%"');
    expect(script).toContain('move /y "%EXE%" "%BAK%"');
    expect(script).toContain('move /y "%NEW%" "%EXE%"');
    expect(script).toContain('start "" /min "%EXE%" --login');
    expect(script).toContain("\r\n");
  });

  test("a game-triggered quit installs without starting the companion again", () => {
    const script = installScript({
      exePath: "C:\\DailyPortal.exe",
      stagedFile: "C:\\data\\update\\DailyPortal-9.9.9.exe",
      pid: 1,
      relaunch: false,
    });
    expect(script).toContain('if "0"=="1" start');
    expect(script).not.toContain('if "1"=="1" start');
  });

  test("percent signs in a path are doubled for batch", () => {
    const script = installScript({
      exePath: "C:\\100%\\DailyPortal.exe",
      stagedFile: "C:\\data\\update\\x.exe",
      pid: 1,
      relaunch: true,
    });
    expect(script).toContain('set "EXE=C:\\100%%\\DailyPortal.exe"');
  });

  test("installOnQuit writes the script on a Windows build", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal.exe");
    const staged = join(dir, "staged.exe");
    writeFileSync(exePath, "old");
    writeFileSync(staged, "new");

    const ok = installOnQuit(
      { version: "9.9.9", sha256: HASH, file: staged, stagedAt: 1 },
      { dir, exePath, platform: "win32", compiled: true, start: false, pid: 99, relaunch: false },
    );
    expect(ok).toBe(true);
    const script = readFileSync(join(updateDir(dir), "install.cmd"), "utf-8");
    expect(script).toContain('set "PID=99"');
    expect(script).toContain(exePath);
  });

  test("installOnQuit does nothing on a source checkout", () => {
    const dir = tempDir();
    const fake = join(dir, "DailyPortal.exe");
    writeFileSync(fake, "old");
    expect(
      installOnQuit(
        { version: "9.9.9", sha256: HASH, file: fake, stagedAt: 1 },
        { dir, exePath: fake, platform: "linux", compiled: false, start: false },
      ),
    ).toBe(false);
  });

  test("applyOnStartup swaps the exe and keeps the previous one", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal.exe");
    const staged = stagedFile("9.9.9", dir);
    mkdirSync(updateDir(dir), { recursive: true });
    writeFileSync(exePath, "old");
    writeFileSync(staged, "new");

    const ok = applyOnStartup(
      { version: "9.9.9", sha256: HASH, file: staged, stagedAt: 1 },
      { dir, exePath, platform: "win32", compiled: true, relaunch: false },
    );

    expect(ok).toBe(true);
    expect(readFileSync(exePath, "utf-8")).toBe("new");
    expect(readFileSync(`${exePath}.bak`, "utf-8")).toBe("old");
    expect(existsSync(`${exePath}.old`)).toBe(false);
    expect(existsSync(staged)).toBe(false);
    expect(readStaged(dir)).toBeNull();
  });

  test("applyOnStartup refuses when the staged file is gone", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal.exe");
    writeFileSync(exePath, "old");
    expect(
      applyOnStartup(
        { version: "9.9.9", sha256: HASH, file: join(dir, "missing.exe"), stagedAt: 1 },
        { dir, exePath, platform: "win32", compiled: true, relaunch: false },
      ),
    ).toBe(false);
    expect(readFileSync(exePath, "utf-8")).toBe("old");
  });
});
