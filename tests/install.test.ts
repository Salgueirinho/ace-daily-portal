import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appDir,
  installApp,
  isSafeZipEntry,
  loaderMetaPath,
  otherPackages,
  readLoaderMeta,
  sha256Hex,
  uninstallApp,
  verifyLoaderDownload,
  writeLoaderMeta,
} from "../src/server/install.ts";
import manifest from "../src/ui/ingame/app.json";

const tempDirs: string[] = [];

function tempAce(): string {
  const dir = mkdtempSync(join(tmpdir(), "ace-portal-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const marker = (ace: string) => join(ace, "Video", "ACEUIAppLoader-dailyportal.settingspreset");

describe("installApp", () => {
  test("installs every app file and the empty loader marker", async () => {
    const ace = tempAce();
    const result = await installApp(ace);

    expect(result.version).toBe(manifest.version);
    expect(result.updated).toBe(true);
    for (const file of ["app.json", "portal.js", "portal.css", "dailyportal.js", "dailyportal.css"]) {
      expect(existsSync(join(appDir(ace), file))).toBe(true);
    }
    expect(statSync(marker(ace)).size).toBe(0);
  });

  test("a second install is a no-op", async () => {
    const ace = tempAce();
    await installApp(ace);
    expect((await installApp(ace)).updated).toBe(false);
  });
});

describe("uninstallApp", () => {
  test("removes the app folder and marker but leaves other mods alone", async () => {
    const ace = tempAce();
    await installApp(ace);
    mkdirSync(join(ace, "mods"), { recursive: true });
    writeFileSync(join(ace, "mods", "SomeOtherMod.kspkg"), "");

    const result = uninstallApp(ace);

    expect(result.removed.length).toBe(2);
    expect(existsSync(appDir(ace))).toBe(false);
    expect(existsSync(marker(ace))).toBe(false);
    expect(existsSync(join(ace, "mods", "SomeOtherMod.kspkg"))).toBe(true);
    expect(result.loaderStillInstalled).toBe(false);
  });

  test("is idempotent", async () => {
    const ace = tempAce();
    await installApp(ace);
    uninstallApp(ace);
    expect(uninstallApp(ace).removed).toEqual([]);
  });
});

describe("otherPackages", () => {
  test("lists non-loader .kspkg files", () => {
    const ace = tempAce();
    mkdirSync(join(ace, "mods"), { recursive: true });
    writeFileSync(join(ace, "mods", "ACEUIAppLoader.kspkg"), "");
    writeFileSync(join(ace, "mods", "VitaCorsa.kspkg"), "");
    writeFileSync(join(ace, "mods", "notes.txt"), "");

    expect(otherPackages(ace)).toEqual(["VitaCorsa.kspkg"]);
  });
});

describe("isSafeZipEntry", () => {
  test("accepts relative release paths", () => {
    expect(isSafeZipEntry("mods/ACEUIAppLoader.kspkg")).toBe(true);
    expect(isSafeZipEntry("mods\\uiresources\\ACEUIAppLoader\\app.json")).toBe(true);
  });

  test("rejects traversal and absolute paths", () => {
    for (const entry of [
      "../evil.kspkg",
      "mods/../../evil",
      "/etc/passwd",
      "C:\\Windows\\evil.dll",
      "C:/Windows/evil.dll",
    ]) {
      expect(isSafeZipEntry(entry)).toBe(false);
    }
  });
});

describe("verifyLoaderDownload", () => {
  const bytes = new TextEncoder().encode("loader zip bytes");
  const base = {
    tag: "v0.27.0",
    asset: "loader.zip",
    url: "https://example/loader.zip",
    size: bytes.length,
    gameBuild: "0.9.1+release.6",
  };

  test("accepts the published digest", () => {
    expect(verifyLoaderDownload({ ...base, sha256: sha256Hex(bytes).toUpperCase() }, bytes)).toBeNull();
  });

  test("rejects a checksum mismatch", () => {
    expect(verifyLoaderDownload({ ...base, sha256: "0".repeat(64) }, bytes)).toBe(
      "the App Loader download does not match the release checksum",
    );
  });

  test("rejects a truncated download even without a digest", () => {
    expect(verifyLoaderDownload({ ...base, size: bytes.length + 10 }, bytes)).toContain("expected");
    expect(verifyLoaderDownload({ ...base, size: 0 }, bytes)).toBeNull();
  });
});

describe("loader metadata", () => {
  test("records and reads the installed release", () => {
    const dir = tempAce();
    const release = {
      tag: "v0.27.0",
      asset: "ACEUIAppLoader-0.27.0-0.9.1+release.6.zip",
      url: "https://example/loader.zip",
      size: 1234,
      gameBuild: "0.9.1+release.6",
      sha256: "a".repeat(64),
    };

    const meta = writeLoaderMeta(release, dir);
    const saved = readLoaderMeta(loaderMetaPath(dir));

    expect(saved).toEqual(meta);
    expect(saved!.tag).toBe("v0.27.0");
    expect(saved!.gameBuild).toBe("0.9.1+release.6");
    expect(saved!.verified).toBe("sha256");
    expect(statSync(loaderMetaPath(dir)).size).toBeGreaterThan(0);
  });

  test("a release without a digest is recorded as size-checked", () => {
    const dir = tempAce();
    writeLoaderMeta({ tag: "v0.1", asset: "x.zip", url: "https://example/x.zip", size: 1, gameBuild: "0.9.1" }, dir);

    expect(readLoaderMeta(loaderMetaPath(dir))!.verified).toBe("size");
  });

  test("a missing or malformed file is null, not an error", () => {
    const dir = tempAce();

    expect(readLoaderMeta(loaderMetaPath(dir))).toBeNull();
    writeFileSync(loaderMetaPath(dir), "{ not json");
    expect(readLoaderMeta(loaderMetaPath(dir))).toBeNull();
    writeFileSync(loaderMetaPath(dir), JSON.stringify({ tag: "v1" }));
    expect(readLoaderMeta(loaderMetaPath(dir))).toBeNull();
  });
});
