/**
 * Release helpers behind `bun run release:notes` and `bun run release:check`.
 *
 * The GitHub release body is the CHANGELOG section for the version being tagged; the check
 * refuses a tag that disagrees with package.json/app.json or has no section, so a release can
 * never ship stale notes or a version the update check would misread.
 *
 *   bun run release:check v0.7.0   (already what CI runs)
 *   bun run release:notes v0.7.0 > RELEASE_NOTES.md
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json";
import manifest from "../ui/ingame/app.json";

const ROOT = join(import.meta.dir, "..", "..");
export const CHANGELOG_PATH = join(ROOT, "CHANGELOG.md");

export interface ReleaseCheckInput {
  version: string;
  manifestVersion: string;
  changelog: string;
  /** Tag being released, e.g. "v0.7.0". Optional for a plain consistency check. */
  tag?: string;
}

export interface ReleaseCheck {
  ok: boolean;
  version: string;
  tag: string;
  errors: string[];
}

/** "v0.7.0" -> "v0.7.0", "0.7.0" -> "v0.7.0". */
export function releaseTag(version: string): string {
  return version.startsWith("v") ? version : `v${version}`;
}

export function normalizeVersion(value: string): string {
  return String(value).trim().replace(/^v/i, "");
}

/**
 * The body of `## [0.7.0]` in a Keep-a-Changelog document, without the heading and the
 * trailing separator. Null when that version has no section.
 */
export function changelogSection(text: string, version: string): string | null {
  const wanted = normalizeVersion(version);
  const lines = text.split(/\r?\n/);
  const body: string[] = [];
  let capturing = false;
  for (const line of lines) {
    const heading = line.match(/^##\s+\[?([^\]\s]+)\]?/);
    if (heading) {
      if (capturing) break;
      if (normalizeVersion(heading[1]) === wanted) capturing = true;
      continue;
    }
    if (capturing) body.push(line);
  }
  if (!capturing) return null;
  const section = body
    .join("\n")
    .trim()
    .replace(/\n{3,}/g, "\n\n");
  return section || null;
}

export function releaseCheck(input: ReleaseCheckInput): ReleaseCheck {
  const version = normalizeVersion(input.version);
  const errors: string[] = [];

  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    errors.push(`package.json version "${input.version}" is not semver (x.y.z)`);
  }
  if (normalizeVersion(input.manifestVersion) !== version) {
    errors.push(`app.json is ${input.manifestVersion}, package.json is ${version}`);
  }
  if (!changelogSection(input.changelog, version)) {
    errors.push(`CHANGELOG.md has no section for ${version}; add "## [${version}]" before tagging`);
  }
  if (input.tag !== undefined && normalizeVersion(input.tag) !== version) {
    errors.push(`tag ${input.tag} does not match package.json version ${version}`);
  }

  return { ok: errors.length === 0, version, tag: releaseTag(input.tag || version), errors };
}

/** Check the working tree (what CI runs). */
export function checkCurrentRelease(tag?: string, changelogPath = CHANGELOG_PATH): ReleaseCheck {
  return releaseCheck({
    version: pkg.version,
    manifestVersion: manifest.version,
    changelog: readFileSync(changelogPath, "utf-8"),
    tag,
  });
}

function usage(): void {
  console.log("Usage:");
  console.log("  bun run release:check [tag]     Verify versions, tag and changelog section");
  console.log("  bun run release:notes [version] Print the changelog section for the release body");
  console.log("");
  console.log("Environment:");
  console.log("  CHANGELOG_PATH                  Read another changelog (defaults to <repo>/CHANGELOG.md)");
}

function main(): void {
  const [command, raw = ""] = process.argv.slice(2);
  const changelogPath = process.env.CHANGELOG_PATH || CHANGELOG_PATH;
  const version = normalizeVersion(raw || pkg.version);

  if (command === "check") {
    const result = checkCurrentRelease(raw || undefined, changelogPath);
    if (!result.ok) {
      for (const error of result.errors) console.error(`  ✗ ${error}`);
      console.error("");
      console.error(`Release ${result.tag} is not ready.`);
      process.exit(1);
    }
    console.log(`Release ${result.tag} is consistent (package.json, app.json, CHANGELOG).`);
    return;
  }

  if (command === "notes") {
    const section = changelogSection(readFileSync(changelogPath, "utf-8"), version);
    if (!section) {
      console.error(`CHANGELOG.md has no section for ${version}.`);
      process.exit(1);
    }
    console.log(section);
    return;
  }

  usage();
  process.exit(command ? 1 : 0);
}

if (import.meta.main) {
  main();
}
