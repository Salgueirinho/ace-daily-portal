import { describe, expect, test } from "bun:test";
import pkg from "../package.json";
import { buildArgs } from "../src/scripts/build-binaries.ts";
import {
  assetName,
  downloadAssetName,
  RELEASE_TARGETS,
  releaseTarget,
  targetByName,
  targetName,
} from "../src/server/release-assets.ts";

describe("release assets", () => {
  test("maps each platform and architecture to the published name", () => {
    expect(assetName("win32", "x64")).toBe("DailyPortal.exe");
    expect(assetName("win32", "arm64")).toBe("DailyPortal.exe");
    expect(assetName("linux", "x64")).toBe("DailyPortal-linux-x64");
    expect(assetName("linux", "arm64")).toBe("DailyPortal-linux-arm64");
    expect(assetName("darwin", "arm64")).toBe("DailyPortal-darwin-arm64");
    expect(assetName("darwin", "x64")).toBe("DailyPortal-darwin-x64");
  });

  test("the updater downloads a gzip off Windows", () => {
    expect(downloadAssetName("win32", "x64")).toBe("DailyPortal.exe");
    expect(downloadAssetName("linux", "x64")).toBe("DailyPortal-linux-x64.gz");
    expect(downloadAssetName("darwin", "arm64")).toBe("DailyPortal-darwin-arm64.gz");
    expect(downloadAssetName("freebsd", "x64")).toBeNull();
  });

  test("has no build for unsupported platforms or architectures", () => {
    expect(assetName("freebsd", "x64")).toBeNull();
    expect(assetName("linux", "ia32")).toBeNull();
    expect(releaseTarget("freebsd", "x64")).toBeNull();
  });

  test("CLI names round-trip and the table has no duplicates", () => {
    for (const target of RELEASE_TARGETS) {
      expect(targetByName(targetName(target))).toBe(target);
      expect(targetName(target)).toMatch(/^(windows|linux|darwin)-(x64|arm64)$/);
    }
    expect(new Set(RELEASE_TARGETS.map((target) => target.asset)).size).toBe(RELEASE_TARGETS.length);
    expect(new Set(RELEASE_TARGETS.map((target) => target.bunTarget)).size).toBe(RELEASE_TARGETS.length);
    expect(targetByName("windows-x64")?.platform).toBe("win32");
    expect(targetByName("nope")).toBeNull();
  });
});

describe("build arguments", () => {
  const windows = targetByName("windows-x64")!;
  const linux = targetByName("linux-arm64")!;

  test("stamps Windows metadata when building on Windows", () => {
    const args = buildArgs(windows, "DailyPortal.exe", "win32");
    expect(args).toContain("--windows-title");
    expect(args).toContain("ACE Daily Portal");
    expect(args).toContain("--windows-publisher");
    expect(args).toContain("--windows-version");
    expect(args).toContain(pkg.version);
    expect(args).toContain("--target=bun-windows-x64");
  });

  test("skips the Windows-only flags in a cross-build", () => {
    const args = buildArgs(windows, "DailyPortal.exe", "linux");
    expect(args).not.toContain("--windows-title");
    expect(args).toContain("--target=bun-windows-x64");
  });

  test("uses the shared asset name and Bun target", () => {
    const args = buildArgs(linux);
    expect(args).toContain("--target=bun-linux-arm64");
    expect(args.join(" ")).toContain(linux.asset);
  });
});
