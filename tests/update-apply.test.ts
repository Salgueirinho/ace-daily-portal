import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyOnStartup,
  autoUpdateSupported,
  cleanupOldExe,
  clearStaged,
  installEnv,
  installOnQuit,
  installScript,
  parseChecksums,
  pendingUpdate,
  posixInstallScript,
  readStaged,
  sha256Hex,
  stagedFile,
  stagedVersion,
  stageFromRelease,
  updateDir,
  updateExecutablePath,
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

  test("only downloads over https, from a real URL, and reports HTTP errors", async () => {
    const from = (url: string): ReleaseInfo => ({
      ...release(),
      assets: [
        { name: "DailyPortal-linux-x64.gz", url, size: 8 },
        { name: "SHA256SUMS.txt", url: SUMS_URL, size: 80 },
      ],
    });
    const options = { dir: tempDir(), fetchImpl: updaterFetch(), platform: "linux" as const, arch: "x64" };
    await expect(stageFromRelease(from("http://github.com/x"), options)).rejects.toThrow("refusing to download");
    await expect(stageFromRelease(from("not a url"), options)).rejects.toThrow("not a download URL");
    await expect(stageFromRelease(release(), { ...options, fetchImpl: updaterFetch({ status: 503 }) })).rejects.toThrow(
      "HTTP 503",
    );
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

describe("pendingUpdate", () => {
  const stage = async (dir: string) =>
    stageFromRelease(release(), { dir, fetchImpl: updaterFetch(), platform: "linux", arch: "x64" });

  test("offers a staged build that is newer than this one", async () => {
    const dir = tempDir();
    await stage(dir);
    expect(pendingUpdate(dir, "0.8.0", "linux", "x64")?.version).toBe("9.9.9");
  });

  test("discards a staged build that would be a downgrade or a reinstall", async () => {
    for (const current of ["9.9.9", "10.0.0"]) {
      const dir = tempDir();
      const staged = await stage(dir);
      expect(pendingUpdate(dir, current, "linux", "x64")).toBeNull();
      expect(existsSync(staged.file)).toBe(false);
      expect(readStaged(dir, "linux", "x64")).toBeNull();
    }
  });

  test("a development build leaves the installed release's download alone", async () => {
    const dir = tempDir();
    const staged = await stage(dir);
    expect(pendingUpdate(dir, "0.0.0", "linux", "x64")).toBeNull();
    expect(existsSync(staged.file)).toBe(true);
  });

  test("a newer release replaces the older download", async () => {
    const dir = tempDir();
    const first = await stage(dir);
    await stageFromRelease(
      { ...release(), version: "9.9.10" },
      { dir, fetchImpl: updaterFetch(), platform: "linux", arch: "x64" },
    );
    expect(existsSync(first.file)).toBe(false);
    expect(readStaged(dir, "linux", "x64")?.version).toBe("9.9.10");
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
    const script = installScript();
    expect(script).toContain('tasklist.exe" /FI "PID eq %DP_UPDATE_PID%"');
    expect(script).toContain('move /y "%DP_UPDATE_EXE%" "%BAK%"');
    expect(script).toContain('move /y "%DP_UPDATE_NEW%" "%DP_UPDATE_EXE%"');
    expect(script).toContain('if "%DP_UPDATE_RELAUNCH%"=="1" start "" /min "%DP_UPDATE_EXE%" --login');
    expect(script).toContain("\r\n");
    // Bare names can resolve to Git's GNU tools, and "timeout" needs a console input.
    expect(script).not.toMatch(/(^|[|\s])(find|tasklist|timeout|ping) /m);
  });

  test("paths reach the Windows script through the environment, unescaped", () => {
    const env = installEnv({
      exePath: "C:\\Users\\Gonçalo\\100% A&B\\DailyPortal.exe",
      stagedFile: join("C:\\data", "update", "DailyPortal-9.9.9.exe"),
      pid: 4321,
      relaunch: false,
    });
    expect(env.DP_UPDATE_EXE).toBe("C:\\Users\\Gonçalo\\100% A&B\\DailyPortal.exe");
    expect(env.DP_UPDATE_STATE).toBe(join("C:\\data", "update", "update.json"));
    expect(env.DP_UPDATE_PID).toBe("4321");
    expect(env.DP_UPDATE_RELAUNCH).toBe("0");
    expect(installEnv({ exePath: "x", stagedFile: "y", pid: 1, relaunch: true }).DP_UPDATE_RELAUNCH).toBe("1");
    // Nothing path-dependent may end up inside the batch file.
    expect(/^[\x00-\x7f]*$/.test(installScript())).toBe(true);
  });

  test.if(process.platform === "win32")(
    "the Windows script really waits and swaps, whatever the path",
    async () => {
      for (const name of ["plain", "Gonçalo ção", "A&B 100% (x)"]) {
        const dir = join(tempDir(), name);
        mkdirSync(updateDir(dir), { recursive: true });
        const exePath = join(dir, "DailyPortal.exe");
        const file = stagedFile("9.9.9", dir, "win32", "x64");
        writeFileSync(exePath, "old");
        writeFileSync(file, "new");
        const state = { version: "9.9.9", sha256: HASH, stagedAt: 1 };
        writeFileSync(join(updateDir(dir), "update.json"), JSON.stringify(state));

        const companion = Bun.spawn(["ping.exe", "-n", "60", "127.0.0.1"], { stdout: "ignore", windowsHide: true });
        const started = installOnQuit(
          { ...state, file },
          { dir, exePath, platform: "win32", compiled: true, pid: companion.pid, relaunch: false },
        );
        expect(started).toBe(true);
        await Bun.sleep(1500);
        expect(readFileSync(exePath, "utf-8")).toBe("old"); // still running: untouched

        companion.kill();
        await companion.exited;
        for (let i = 0; i < 80 && existsSync(join(updateDir(dir), "update.json")); i += 1) await Bun.sleep(100);
        expect(readFileSync(exePath, "utf-8")).toBe("new");
        expect(readFileSync(`${exePath}.bak`, "utf-8")).toBe("old");
        expect(existsSync(join(updateDir(dir), "update.json"))).toBe(false);
        await Bun.sleep(300); // let cmd release the folder before it is deleted
      }
    },
    45_000,
  );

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
    expect(readFileSync(join(updateDir(dir), "install.cmd"), "utf-8")).toBe(installScript());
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

  test("a failed copy puts the running binary back", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal.exe");
    const staged = join(dir, "staged-folder"); // copying a folder over a file fails
    mkdirSync(staged);
    writeFileSync(exePath, "old");
    expect(
      applyOnStartup(
        { version: "9.9.9", sha256: HASH, file: staged, stagedAt: 1 },
        { dir, exePath, platform: "win32", compiled: true, relaunch: false },
      ),
    ).toBe(false);
    expect(readFileSync(exePath, "utf-8")).toBe("old");
    expect(existsSync(`${exePath}.old`)).toBe(false);
  });

  test("cleanupOldExe removes a half-finished swap and keeps the backup", () => {
    const dir = tempDir();
    const exePath = join(dir, "DailyPortal.exe");
    for (const suffix of ["", ".old", ".bak"]) writeFileSync(exePath + suffix, "x");
    cleanupOldExe(exePath);
    expect(existsSync(`${exePath}.old`)).toBe(false);
    expect(existsSync(`${exePath}.bak`)).toBe(true);
  });

  test("updateExecutablePath is the running binary", () => {
    expect(existsSync(updateExecutablePath())).toBe(true);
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
