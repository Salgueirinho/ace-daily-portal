import { describe, expect, test } from "bun:test";
import pkg from "../package.json";
import {
  changelogSection,
  checkCurrentRelease,
  normalizeVersion,
  releaseCheck,
  releaseTag,
} from "../src/scripts/release.ts";

const SAMPLE = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "## [0.2.0] - 2026-02-02",
  "",
  "### Added",
  "",
  "- second thing",
  "",
  "## [0.1.0] - 2026-01-01",
  "",
  "### Added",
  "",
  "- first thing",
  "",
].join("\n");

describe("changelog sections", () => {
  test("extracts one version and stops at the next heading", () => {
    expect(changelogSection(SAMPLE, "0.2.0")).toBe("### Added\n\n- second thing");
    expect(changelogSection(SAMPLE, "v0.1.0")).toBe("### Added\n\n- first thing");
    expect(changelogSection(SAMPLE, "0.2.0")).not.toContain("first thing");
  });

  test("returns null for versions that are absent or empty", () => {
    expect(changelogSection(SAMPLE, "9.9.9")).toBeNull();
    expect(changelogSection(SAMPLE, "Unreleased")).toBeNull();
    expect(changelogSection("## [0.2.0]\n\n## [0.1.0]\n- x", "0.2.0")).toBeNull();
  });

  test("accepts headings without brackets", () => {
    expect(changelogSection("## 1.2.3 - today\n\n- did a thing\n", "1.2.3")).toBe("- did a thing");
  });

  test("normalises v-prefixes", () => {
    expect(normalizeVersion("v1.2.3")).toBe("1.2.3");
    expect(normalizeVersion(" 1.2.3 ")).toBe("1.2.3");
    expect(releaseTag("0.7.0")).toBe("v0.7.0");
    expect(releaseTag("v0.7.0")).toBe("v0.7.0");
  });
});

describe("releaseCheck", () => {
  const input = { version: "0.2.0", manifestVersion: "0.2.0", changelog: SAMPLE, tag: "v0.2.0" };

  test("accepts a consistent release", () => {
    expect(releaseCheck(input)).toEqual({ ok: true, version: "0.2.0", tag: "v0.2.0", errors: [] });
  });

  test("catches version drift, missing notes and the wrong tag", () => {
    expect(releaseCheck({ ...input, manifestVersion: "0.1.0" }).errors[0]).toContain("app.json");
    expect(releaseCheck({ ...input, changelog: "# empty" }).errors[0]).toContain("CHANGELOG.md");
    expect(releaseCheck({ ...input, tag: "v0.3.0" }).errors[0]).toContain("does not match");
    expect(releaseCheck({ ...input, version: "0.2" }).errors[0]).toContain("semver");
  });

  test("allows a check without a tag", () => {
    expect(releaseCheck({ ...input, tag: undefined }).ok).toBe(true);
  });

  test("the working tree is release-ready", () => {
    const current = checkCurrentRelease();
    expect(current.errors).toEqual([]);
    expect(current.ok).toBe(true);
    expect(current.version).toBe(pkg.version);
    expect(checkCurrentRelease(`v${pkg.version}`).ok).toBe(true);
    expect(checkCurrentRelease("v0.0.1").ok).toBe(false);
  });
});
