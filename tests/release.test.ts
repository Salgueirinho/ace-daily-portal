import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  changelogSection,
  normalizeVersion,
  releaseCheck,
  stampVersion,
  VERSION_FILES,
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
  });
});

describe("releaseCheck", () => {
  test("takes the version from the tag, with or without a v", () => {
    expect(releaseCheck({ tag: "v0.2.0" })).toEqual({ ok: true, version: "0.2.0", errors: [] });
    expect(releaseCheck({ tag: "0.2.0" })).toEqual({ ok: true, version: "0.2.0", errors: [] });
  });

  test("refuses anything the update check would misread", () => {
    for (const tag of [
      "",
      "v",
      "0.2",
      "v0.2",
      "v1.2.3.4",
      "v0.2.0-beta",
      "v01.2.3",
      "release-0.2.0",
      "V0.2.0",
      "v0.2.0 ",
    ]) {
      expect({ tag, ok: releaseCheck({ tag }).ok }).toEqual({ tag, ok: false });
    }
    expect(releaseCheck({ tag: "v0.0.0" }).errors[0]).toContain("development version");
  });

  test("refuses a version nobody would update to", () => {
    const published = ["v0.10.0", "v0.9.0", "nightly"];
    expect(releaseCheck({ tag: "v0.9.5", published }).errors[0]).toContain("older than the published 0.10.0");
    expect(releaseCheck({ tag: "v0.10.1", published }).ok).toBe(true);
    // The release page publishes first: its own release is already in the list.
    expect(releaseCheck({ tag: "v0.10.0", published }).ok).toBe(true);
    expect(releaseCheck({ tag: "0.10.0", published }).errors[0]).toContain("already published as v0.10.0");
  });
});

describe("stamping the version", () => {
  test("changes only the top-level version", () => {
    const json = '{\n  "name": "x",\n  "version": "0.0.0",\n  "deps": {\n    "version": "^1.0.0"\n  }\n}\n';
    expect(stampVersion(json, "1.2.3")).toBe(json.replace('"0.0.0"', '"1.2.3"'));
    expect(() => stampVersion('{\n  "name": "x"\n}\n', "1.2.3")).toThrow();
  });

  test("covers the files the builds read", () => {
    expect(VERSION_FILES).toHaveLength(2);
    for (const file of VERSION_FILES) {
      const before = JSON.parse(readFileSync(file, "utf-8"));
      const after = JSON.parse(stampVersion(readFileSync(file, "utf-8"), "12.34.56"));
      expect(after).toEqual({ ...before, version: "12.34.56" });
    }
  });
});
