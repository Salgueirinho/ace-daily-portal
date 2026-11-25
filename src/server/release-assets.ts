/**
 * The companion binaries published on a release, in one place.
 *
 * The build script, the release workflow and the self-updater all read this table. A new
 * platform is a row here plus a build job; the updater then finds the asset by name and
 * never has to guess an extension or an architecture.
 */
export type ReleasePlatform = "win32" | "linux" | "darwin";
export type ReleaseArch = "x64" | "arm64";

export interface ReleaseTarget {
  platform: ReleasePlatform;
  arch: ReleaseArch;
  /** Exact GitHub release asset name (also the file the build script writes). */
  asset: string;
  /** `bun build --compile --target=` value. */
  bunTarget: string;
}

export const RELEASE_TARGETS: ReleaseTarget[] = [
  // One Windows binary: the x64 build also runs on Windows on ARM through emulation.
  { platform: "win32", arch: "x64", asset: "DailyPortal.exe", bunTarget: "bun-windows-x64" },
  { platform: "linux", arch: "x64", asset: "DailyPortal-linux-x64", bunTarget: "bun-linux-x64" },
  { platform: "linux", arch: "arm64", asset: "DailyPortal-linux-arm64", bunTarget: "bun-linux-arm64" },
  { platform: "darwin", arch: "arm64", asset: "DailyPortal-darwin-arm64", bunTarget: "bun-darwin-arm64" },
  { platform: "darwin", arch: "x64", asset: "DailyPortal-darwin-x64", bunTarget: "bun-darwin-x64" },
];

/** The target this process should update, or null on a platform the project does not ship. */
export function releaseTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ReleaseTarget | null {
  if (platform === "win32") return RELEASE_TARGETS[0];
  return RELEASE_TARGETS.find((target) => target.platform === platform && target.arch === arch) ?? null;
}

/** The release asset name for a platform, or null when there is no build for it. */
export function assetName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  return releaseTarget(platform, arch)?.asset ?? null;
}

/**
 * The file the updater downloads. Windows ships the exe raw; Linux/macOS publish a gzip of
 * the same binary, because the tarball is for first installs and the updater only needs one
 * file. The checksum list covers this download, not the unpacked binary.
 */
export function downloadAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const asset = assetName(platform, arch);
  if (!asset) return null;
  return platform === "win32" ? asset : `${asset}.gz`;
}

/** CLI name for a target (`windows-x64`, `linux-arm64`, ...). */
export function targetName(target: ReleaseTarget): string {
  return `${target.platform === "win32" ? "windows" : target.platform}-${target.arch}`;
}

/** Look up a target by its CLI name (`linux-x64`, `darwin-arm64`, ...). */
export function targetByName(name: string): ReleaseTarget | null {
  return RELEASE_TARGETS.find((target) => targetName(target) === name) ?? null;
}
