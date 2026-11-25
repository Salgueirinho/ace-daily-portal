/**
 * Builds the companion binaries that go on a GitHub release.
 *
 *   bun run build:exe                       Windows x64 (DailyPortal.exe)
 *   bun run build:linux                     Linux x64 + arm64
 *   bun run build:macos                     macOS arm64 + x64
 *   bun run build:binaries <target> ...     any row in src/server/release-assets.ts
 *
 * The asset names live in release-assets.ts, shared with the self-updater. Bun can
 * cross-compile every target; the macOS binaries still need an ad-hoc signature, which
 * `codesign` applies when this script runs on macOS (release CI builds them there).
 */
import { chmodSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json";
import {
  RELEASE_TARGETS,
  type ReleaseTarget,
  releaseTarget,
  targetByName,
  targetName,
} from "../server/release-assets.ts";

const ROOT = join(import.meta.dir, "..", "..");
const DIST = join(ROOT, "dist");
const ENTRY = join(ROOT, "src", "server", "entry.ts");
const ICON = join(ROOT, "src", "ui", "app", "icon.ico");

/** `bun build` arguments for one target. Exported so a test can guard the Windows metadata. */
export function buildArgs(
  target: ReleaseTarget,
  outfile = join(DIST, target.asset),
  host: NodeJS.Platform = process.platform,
): string[] {
  const args = ["build", ENTRY, "--compile", "--minify", `--target=${target.bunTarget}`, "--outfile", outfile];
  // Bun only accepts the icon, console and PE version-info flags when it compiles on Windows. Release CI
  // builds the exe there; a cross-build here still works, just without the metadata.
  if (target.platform === "win32" && host === "win32") {
    args.push(
      // A tray app: no terminal on a double click, at login or behind the game.
      "--windows-hide-console",
      "--windows-icon",
      ICON,
      "--windows-title",
      "ACE Daily Portal",
      "--windows-description",
      "acevo.gg daily races inside Assetto Corsa EVO",
      "--windows-publisher",
      "Salgueirinho",
      "--windows-version",
      pkg.version,
      "--windows-copyright",
      "MIT License",
    );
  }
  return args;
}

function run(command: string[], what: string): void {
  const result = Bun.spawnSync(command, { cwd: ROOT, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${what} failed with exit code ${result.exitCode}`);
}

function buildOne(target: ReleaseTarget): void {
  mkdirSync(DIST, { recursive: true });
  const outfile = join(DIST, target.asset);
  if (target.platform === "win32" && process.platform !== "win32") {
    console.log("! Windows metadata is only stamped when building on Windows; release CI builds it there.");
  }
  run([process.execPath, ...buildArgs(target, outfile)], `building ${target.asset}`);

  if (target.platform !== "win32") chmodSync(outfile, 0o755);

  // Apple Silicon refuses an unsigned Mach-O. Bun normally ad-hoc signs its output, but
  // cross-compiled signatures have regressed before; re-signing here is idempotent.
  if (target.platform === "darwin" && process.platform === "darwin") {
    run(["codesign", "--force", "--sign", "-", outfile], `ad-hoc signing ${target.asset}`);
  }

  const size = statSync(outfile).size;
  console.log(`✓ ${target.asset} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

function targetsFromArgs(args: string[]): ReleaseTarget[] {
  if (args.length === 0) {
    const host = releaseTarget();
    if (!host) throw new Error(`no release build for ${process.platform} ${process.arch}`);
    return [host];
  }
  if (args.includes("all")) return RELEASE_TARGETS;

  return args.map((name) => {
    const target = targetByName(name);
    if (!target) {
      const supported = RELEASE_TARGETS.map((entry) => targetName(entry)).join(", ");
      throw new Error(`unknown target "${name}"; use one of: ${supported}, or "all"`);
    }
    return target;
  });
}

function main(): void {
  const targets = targetsFromArgs(process.argv.slice(2));
  for (const target of targets) buildOne(target);

  if (targets.some((target) => target.platform === "darwin") && process.platform !== "darwin") {
    console.log("! macOS binaries built off macOS are unsigned; the release workflow builds them on a Mac.");
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
