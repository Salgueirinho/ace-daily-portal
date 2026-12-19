/**
 * bun run build:exe [version]   builds dist/DailyPortal.exe (windowless, with its icon and PE
 *                               version info).
 *
 * With a version (the release tag, e.g. v0.2.0) it is stamped into package.json first, so the
 * exe reports it; CI does this on the throwaway checkout. Never commit the stamped version.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const tag = process.argv[2];
if (tag) {
  const version = tag.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`not a release version: ${tag}`);
  const file = join(root, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf-8"));
  pkg.version = version;
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf-8")).version as string;

const result = Bun.spawnSync(
  [
    process.execPath,
    "build",
    "--compile",
    "--minify",
    "--windows-hide-console",
    "--windows-title",
    "ACE Daily Portal",
    "--windows-description",
    "acevo.gg daily races inside Assetto Corsa EVO",
    "--windows-icon",
    join(root, "assets", "icon.ico"),
    "--windows-version",
    `${version}.0`,
    join(root, "src", "server", "entry.ts"),
    "--outfile",
    join(root, "dist", "DailyPortal.exe"),
  ],
  { stdout: "inherit", stderr: "inherit" },
);
if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
console.log(`dist/DailyPortal.exe (${version})`);
