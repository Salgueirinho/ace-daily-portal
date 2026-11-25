import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import {
  appDir,
  detectGameBuild,
  installApp,
  isSafeZipEntry,
  loaderMetaPath,
  loaderPackageFromZip,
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

/** A small zip with stored or deflated entries, like the loader releases. */
function zip(files: Array<{ name: string; data: string; deflate?: boolean }>): Uint8Array {
  const bodies: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = Buffer.from(file.data);
    const data = file.deflate ? deflateRawSync(raw) : raw;
    const name = Buffer.from(file.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(4, 28); // a local extra field the directory does not have
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(file.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc32(raw) >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    bodies.push(local, name, Buffer.alloc(4), data);
    directory.push(central, name);
    offset += 30 + name.length + 4 + data.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...bodies, entries, end, Buffer.from("comment")]));
}

describe("loaderPackageFromZip", () => {
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();
  const data = "package ".repeat(200);

  test("unpacks stored and deflated packages, with either slash", () => {
    for (const deflate of [true, false]) {
      for (const name of ["mods/ACEUIAppLoader.kspkg", "mods\\ACEUIAppLoader.kspkg"]) {
        const bytes = zip([
          { name: "README.txt", data: "hi" },
          { name, data, deflate },
        ]);
        expect(text(loaderPackageFromZip(bytes))).toBe(data);
      }
    }
  });

  test("refuses unsafe paths, a missing package and anything that is not a zip", () => {
    const good = { name: "mods/ACEUIAppLoader.kspkg", data };
    expect(() => loaderPackageFromZip(zip([good, { name: "../evil", data: "x" }]))).toThrow("unsafe path");
    expect(() => loaderPackageFromZip(zip([{ name: "other.txt", data: "x" }]))).toThrow("does not contain");
    expect(() => loaderPackageFromZip(new TextEncoder().encode("<html>not a zip</html>"))).toThrow("could not read");
    expect(() => loaderPackageFromZip(new Uint8Array())).toThrow("could not read");
  });

  test("refuses corrupt and truncated data", () => {
    const bytes = zip([{ name: "mods/ACEUIAppLoader.kspkg", data }]);
    bytes[100] ^= 0xff;
    expect(() => loaderPackageFromZip(bytes)).toThrow("corrupt");
    expect(() => loaderPackageFromZip(zip([{ name: "mods/ACEUIAppLoader.kspkg", data }]).subarray(0, 300))).toThrow(
      "could not read",
    );
  });
});

describe("detectGameBuild", () => {
  test("reads the version near the top of the newest log", () => {
    const ace = tempAce();
    expect(detectGameBuild(ace)).toBeNull();
    mkdirSync(join(ace, "Logs"));
    writeFileSync(join(ace, "Logs", "log-1.txt"), `Assetto Corsa EVO version 0.9.1+release.6\n${"x".repeat(200_000)}`);
    expect(detectGameBuild(ace)).toBe("0.9.1+release.6");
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
