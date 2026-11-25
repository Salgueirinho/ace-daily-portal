/**
 * Release helpers. The tag is the version: the repository only carries 0.0.0, and the release
 * workflow stamps the tag's version into the files that end up in the builds, without a commit.
 *
 *   bun run release:check v0.2.0   is this a tag the update check understands, and newer than
 *                                  the published ones (PUBLISHED_TAGS, whitespace separated)?
 *   bun run release:stamp v0.2.0   write 0.2.0 into package.json and app.json
 *   bun run release:notes v0.2.0   the CHANGELOG section, if there is one (exit 1 otherwise)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, DEV_VERSION } from "../server/update-check.ts";

const ROOT = join(import.meta.dir, "..", "..");
export const CHANGELOG_PATH = join(ROOT, "CHANGELOG.md");

/** What carries the version into the builds. */
export const VERSION_FILES = [join(ROOT, "package.json"), join(ROOT, "src", "ui", "ingame", "app.json")];

export interface ReleaseCheckInput {
  /** Tag being released, e.g. "v0.7.0" or "0.7.0". */
  tag: string;
  /** Tags of the published releases. The tag's own release may be among them. */
  published?: string[];
}

export interface ReleaseCheck {
  ok: boolean;
  version: string;
  errors: string[];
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

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function releaseCheck(input: ReleaseCheckInput): ReleaseCheck {
  const version = normalizeVersion(input.tag);
  const errors: string[] = [];

  if (!/^v?\d\S*$/.test(input.tag) || !SEMVER.test(version)) {
    errors.push(`tag "${input.tag}" must look like v0.2.0 (three numbers)`);
  } else if (version === DEV_VERSION) {
    errors.push(`${DEV_VERSION} is the development version and cannot be released`);
  } else {
    // A companion only updates to a higher number, so nobody would ever get this one.
    const newer = (input.published ?? [])
      .map(normalizeVersion)
      .filter((other) => SEMVER.test(other) && other !== version && compareVersions(other, version) > 0)
      .sort(compareVersions)
      .pop();
    if (newer) errors.push(`tag ${input.tag} is older than the published ${newer}`);
    const twin = (input.published ?? []).find((other) => other !== input.tag && normalizeVersion(other) === version);
    if (twin) errors.push(`${version} is already published as ${twin}`);
  }

  return { ok: errors.length === 0, version, errors };
}

/** Replace the top-level "version" of a JSON file, keeping every other byte. */
export function stampVersion(json: string, version: string): string {
  const matches = [...json.matchAll(/^( {2}"version":\s*")[^"]*(")/gm)];
  if (matches.length !== 1) throw new Error("expected exactly one top-level version");
  const [match] = matches;
  return `${json.slice(0, match.index)}${match[1]}${version}${match[2]}${json.slice(match.index + match[0].length)}`;
}

function usage(): void {
  console.log("Usage:");
  console.log("  bun run release:check <tag>     Is this tag releasable? (PUBLISHED_TAGS: the published ones)");
  console.log("  bun run release:stamp <tag>     Write the tag's version into package.json and app.json");
  console.log("  bun run release:notes <tag>     Print the changelog section, if there is one");
  console.log("");
  console.log("Environment:");
  console.log("  CHANGELOG_PATH                  Read another changelog (defaults to <repo>/CHANGELOG.md)");
}

function main(): void {
  const [command, tag = ""] = process.argv.slice(2);

  if (tag && (command === "check" || command === "stamp")) {
    const published = (process.env.PUBLISHED_TAGS ?? "").split(/\s+/).filter(Boolean);
    const result = releaseCheck({ tag, published });
    if (!result.ok) {
      for (const error of result.errors) console.error(`  ✗ ${error}`);
      process.exit(1);
    }
    if (command === "check") {
      console.log(`${tag} can be released as ${result.version}.`);
      return;
    }
    for (const file of VERSION_FILES) {
      writeFileSync(file, stampVersion(readFileSync(file, "utf-8"), result.version));
    }
    console.log(`Stamped ${result.version}. Not for committing: the repository stays on ${DEV_VERSION}.`);
    return;
  }

  if (tag && command === "notes") {
    const section = changelogSection(readFileSync(process.env.CHANGELOG_PATH || CHANGELOG_PATH, "utf-8"), tag);
    if (!section) {
      console.error(`CHANGELOG.md has no section for ${normalizeVersion(tag)}.`);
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
