import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyOnStartup,
  autoUpdateSupported,
  clearStaged,
  installOnQuit,
  installScript,
  parseChecksums,
  posixInstallScript,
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

const BASE = "https://github.com/Salgueirinho/ace-daily-portal/releases/download/v9.9.9";
const SUMS_URL = `${BASE}/SHA256SUMS.txt`;

const BYTES = new TextEncoder().encode("fake-binary");
const GZ = new Uint8Array(Bun.gzipSync(BYTES));
const HASH = sha256Hex(BYTES);
const GZ_HASH = sha256Hex(GZ);

/** The asset on the release: the exe raw, everything else gzipped. */
function downloadName(asset: string): string {
  return asset.endsWith(".exe") ? asset : `${asset}.gz`;
}

function release(asset = "DailyPortal-linux-x64"): ReleaseInfo {
  const download = downloadName(asset);
  const bytes = download.endsWith(".gz") ? GZ : BYTES;
  return {
    version: "9.9.9",
    url: "https://github.com/Salgueirinho/ace-daily-portal/releases/tag/v9.9.9",
    name: "Nine point nine",
    publishedAt: "2026-12-01T00:00:00Z",
    assets: [
      { name: download, url: `${BASE}/${download}`, size: bytes.length },
      { name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 },
    ],
  };
}

function updaterFetch(
  options: { asset?: string; sums?: string; bytes?: Uint8Array; status?: number } = {},
): typeof fetch {
  const download = downloadName(options.asset ?? "DailyPortal-linux-x64");
  const bytes = options.bytes ?? (download.endsWith(".gz") ? GZ : BYTES);
  const assetUrl = `${BASE}/${download}`;
  const hash = options.bytes ? sha256Hex(options.bytes) : download.endsWith(".gz") ? GZ_HASH : HASH;
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const status = options.status ?? 200;
    if (url === SUMS_URL) {
      return new Response(options.sums ?? `${hash}  ${download}\n`, { status });
    }
    if (url === assetUrl) {
      const body = bytes as unknown as BodyInit;
      return new Response(body, {
        status,
        headers: { "content-length": String(bytes.length) },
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
    expect(sha256Hex(new TextEncoder().encode("hello"))).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });
});

describe("staged names", () => {
  test("follow the published asset for the platform", () => {
    expect(stagedFile("9.9.9", "/data", "win32", "x64")).toBe(join("/data", "update", "DailyPortal-9.9.9.exe"));
    expect(stagedFile("9.9.9", "/data", "linux", "x64")).toBe(join("/data", "update", "DailyPortal-linux-x64-9.9.9"));
    expect(stagedFile("9.9.9", "/data", "darwin", "arm64")).toBe(
      join("/data", "update", "DailyPortal-darwin-arm64-9.9.9"),
    );
  });
});

describe("stageFromRelease", () => {
  test("downloads, verifies and records this platform's binary", async () => {
    const dir = tempDir();
    const staged = await stageFromRelease(release(), {
      dir,
      fetchImpl: updaterFetch(),
      now: () => 1234,
      platform: "linux",
      arch: "x64",
    });

    expect(staged).toEqual({
      version: "9.9.9",
      sha256: GZ_HASH,
      file: stagedFile("9.9.9", dir, "linux", "x64"),
      stagedAt: 1234,
    });
    expect(readStaged(dir, "linux", "x64")?.version).toBe("9.9.9");
    expect(stagedVersion(dir, "linux", "x64")).toBe("9.9.9");
    expect(readFileSync(staged.file)).toEqual(Buffer.from(BYTES));
  });

  test("picks the Windows asset on Windows", async () => {
    const dir = tempDir();
    const staged = await stageFromRelease(release("DailyPortal.exe"), {
      dir,
      fetchImpl: updaterFetch({ asset: "DailyPortal.exe" }),
      platform: "win32",
      arch: "x64",
    });
    expect(staged.file).toBe(stagedFile("9.9.9", dir, "win32", "x64"));
    expect(staged.file.endsWith(".exe")).toBe(true);
    expect(readFileSync(staged.file)).toEqual(Buffer.from(BYTES));
  });

  test("refuses a download that does not match the published hash", async () => {
    const dir = tempDir();
    const wrong = `${"a".repeat(64)}  DailyPortal-linux-x64.gz\n`;
    await expect(
      stageFromRelease(release(), {
        dir,
        fetchImpl: updaterFetch({ sums: wrong }),
        platform: "linux",
        arch: "x64",
      }),
    ).rejects.toThrow("checksum mismatch");
    expect(readStaged(dir, "linux", "x64")).toBeNull();
  });

  test("refuses a release without the binary or the checksum list", async () => {
    const dir = tempDir();
    const noBinary: ReleaseInfo = {
      ...release(),
      assets: [{ name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 }],
    };
    await expect(
      stageFromRelease(noBinary, { dir, fetchImpl: updaterFetch(), platform: "linux", arch: "x64" }),
    ).rejects.toThrow("has no DailyPortal-linux-x64.gz");

    const noSums: ReleaseInfo = {
      ...release(),
      assets: [{ name: "DailyPortal-linux-x64.gz", url: `${BASE}/DailyPortal-linux-x64.gz`, size: GZ.length }],
    };
    await expect(
      stageFromRelease(noSums, { dir, fetchImpl: updaterFetch(), platform: "linux", arch: "x64" }),
    ).rejects.toThrow("has no SHA256SUMS.txt");
  });

  test("refuses a platform without a published build", async () => {
    await expect(
      stageFromRelease(release(), { dir: tempDir(), fetchImpl: updaterFetch(), platform: "freebsd", arch: "x64" }),
    ).rejects.toThrow("no companion build");
  });

  test("only downloads from GitHub", async () => {
    const evil: ReleaseInfo = {
      ...release(),
      assets: [
        { name: "DailyPortal-linux-x64.gz", url: "https://evil.example/DailyPortal", size: 8 },
        { name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 },
      ],
    };
    await expect(
      stageFromRelease(evil, { dir: tempDir(), fetchImpl: updaterFetch(), platform: "linux", arch: "x64" }),
    ).rejects.toThrow("refusing to download");
  });

  test("caps the download size", async () => {
    await expect(
      stageFromRelease(release(), {
        dir: tempDir(),
        fetchImpl: updaterFetch(),
        maxBytes: 4,
        platform: "linux",
        arch: "x64",
      }),
    ).rejects.toThrow("larger than");
  });

  test("a state without its file is not an update", async () => {
    const dir = tempDir();
    await stageFromRelease(release(), {
      dir,
      fetchImpl: updaterFetch(),
      platform: "linux",
      arch: "x64",
    });
    rmSync(stagedFile("9.9.9", dir, "linux", "x64"));
    expect(readStaged(dir, "linux", "x64")).toBeNull();
    expect(stagedVersion(dir, "linux", "x64")).toBeNull();
  });

  test("clearStaged removes the file and the state", async () => {
    const dir = tempDir();
    const staged = await stageFromRelease(release(), {
      dir,
      fetchImpl: updaterFetch(),
      platform: "linux",
      arch: "x64",
    });
    clearStaged(dir, "linux", "x64");
    expect(existsSync(staged.file)).toBe(false);
    expect(readStaged(dir, "linux", "x64")).toBeNull();
    expect(existsSync(updateDir(dir))).toBe(true);
  });
});

describe("auto-update support", () => {
  test("packaged builds with a published target self-update", () => {
    expect(autoUpdateSupported("win32", true, "x64")).toBe(true);
    expect(autoUpdateSupported("linux", true, "x64")).toBe(true);
    expect(autoUpdateSupported("linux", true, "arm64")).toBe(true);
    expect(autoUpdateSupported("darwin", true, "arm64")).toBe(true);
  });

  test("source checkouts and unsupported platforms do not", () => {
    expect(autoUpdateSupported("win32", false, "x64")).toBe(false);
    expect(autoUpdateSupported("linux", false, "x64")).toBe(false);
    expect(autoUpdateSupported("freebsd", true, "x64")).toBe(false);
    expect(autoUpdateSupported("linux", true, "ia32")).toBe(false);
  });
});

describe("installing", () => {
  test("the Windows swap script waits for the pid, keeps a backup and relaunches", () => {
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

  test("the POSIX swap script waits, swaps, keeps a backup and removes the state", () => {
    const script = posixInstallScript({
      exePath: "/home/me/Downloads/DailyPortal",
      stagedFile: "/home/me/.local/share/ACE Daily Portal/update/DailyPortal-linux-x64-9.9.9",
      pid: 4321,
      relaunch: true,
      stateFile: "/home/me/.local/share/ACE Daily Portal/update/update.json",
    });

    expect(script.startsWith("#!/bin/sh")).toBe(true);
    expect(script).toContain("EXE='/home/me/Downloads/DailyPortal'");
    expect(script).toContain('while kill -0 "$PID" 2>/dev/null; do');
    expect(script).toContain('mv -f "$EXE" "$BAK"');
    expect(script).toContain('mv -f "$NEW" "$EXE"');
    expect(script).toContain('chmod 755 "$EXE"');
    expect(script).toContain('rm -f "$STATE"');
    expect(script).toContain('nohup "$EXE" --login');
  });

  test("the POSIX script does not relaunch after a game-triggered quit", () => {
    const script = posixInstallScript({
      exePath: "/opt/DailyPortal",
      stagedFile: "/tmp/new",
      pid: 1,
      relaunch: false,
    });
    expect(script).toContain('if [ "0" = "1" ]; then');
    expect(script).not.toContain('if [ "1" = "1" ]; then');
  });

  test("POSIX paths with quotes stay one argument", () => {
    const script = posixInstallScript({
      exePath: "/home/o'neil/ACE Portal",
      stagedFile: "/tmp/new",
      pid: 1,
      relaunch: true,
    });
    expect(script).toContain("EXE='/home/o'\\''neil/ACE Portal'");
  });

  test("installOnQuit writes install.cmd on Windows", () => {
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

  test("installOnQuit writes an executable install.sh on Linux", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal-linux-x64");
    const staged = join(dir, "staged");
    writeFileSync(exePath, "old");
    writeFileSync(staged, "new");

    const ok = installOnQuit(
      { version: "9.9.9", sha256: HASH, file: staged, stagedAt: 1 },
      { dir, exePath, platform: "linux", compiled: true, start: false, pid: 99, relaunch: true },
    );
    expect(ok).toBe(true);
    const file = join(updateDir(dir), "install.sh");
    const script = readFileSync(file, "utf-8");
    expect(script).toContain("PID=99");
    expect(script).toContain(exePath);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o700);
  });

  test("installOnQuit does nothing on a source checkout", () => {
    const dir = tempDir();
    const fake = join(dir, "DailyPortal");
    writeFileSync(fake, "old");
    expect(
      installOnQuit(
        { version: "9.9.9", sha256: HASH, file: fake, stagedAt: 1 },
        { dir, exePath: fake, platform: "linux", compiled: false, start: false },
      ),
    ).toBe(false);
  });

  test("applyOnStartup swaps the Windows exe and keeps the previous one", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal.exe");
    const staged = stagedFile("9.9.9", dir, "win32", "x64");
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
    expect(readStaged(dir, "win32", "x64")).toBeNull();
  });

  test("applyOnStartup makes the Linux binary executable", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal-linux-x64");
    const staged = stagedFile("9.9.9", dir, "linux", "x64");
    mkdirSync(updateDir(dir), { recursive: true });
    writeFileSync(exePath, "old");
    writeFileSync(staged, "new");

    const ok = applyOnStartup(
      { version: "9.9.9", sha256: HASH, file: staged, stagedAt: 1 },
      { dir, exePath, platform: "linux", compiled: true, relaunch: false },
    );

    expect(ok).toBe(true);
    expect(readFileSync(exePath, "utf-8")).toBe("new");
    if (process.platform !== "win32") expect(statSync(exePath).mode & 0o777).toBe(0o700);
    expect(readStaged(dir, "linux", "x64")).toBeNull();
  });

  test("applyOnStartup refuses when the staged file is gone", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal");
    writeFileSync(exePath, "old");
    expect(
      applyOnStartup(
        { version: "9.9.9", sha256: HASH, file: join(dir, "missing"), stagedAt: 1 },
        { dir, exePath, platform: "linux", compiled: true, relaunch: false },
      ),
    ).toBe(false);
    expect(readFileSync(exePath, "utf-8")).toBe("old");
  });
});
