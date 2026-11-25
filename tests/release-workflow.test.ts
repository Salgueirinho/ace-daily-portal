import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASE_TARGETS } from "../src/server/release-assets.ts";

const workflow = readFileSync(join(import.meta.dir, "..", ".github", "workflows", "release.yml"), "utf-8");

describe("release workflow", () => {
  test("still releases on a tag push", () => {
    expect(workflow).toContain("push:");
    expect(workflow).toContain('tags:\n      - "v*"');
  });

  test("can be started from the Actions UI with a draft by default", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("tag:");
    expect(workflow).toContain("draft:");
    expect(workflow).toContain("default: true");
    expect(workflow).toContain("inputs.tag");
  });

  test("builds first and can leave the release as a draft", () => {
    expect(workflow).toContain("gh release create");
    expect(workflow).toContain("--draft");
    expect(workflow).toContain('--target "$GITHUB_SHA"');
    expect(workflow).toContain("gh release upload");
  });

  test("every job that builds or checks takes the version from the tag", () => {
    for (const job of ["check", "build-linux", "build-windows"]) {
      const body = workflow.split(`\n  ${job}:\n`)[1].split(/\n {2}[a-z-]+:\n/)[0];
      const stamp = body.indexOf('bun run release:stamp "$TAG"');
      expect(stamp).toBeGreaterThan(0);
      for (const use of ["bun run check", "bun run build:linux", "bun run build:app-loader", "bun run build:exe"]) {
        if (body.includes(use)) expect(body.indexOf(use)).toBeGreaterThan(stamp);
      }
    }
  });

  test("uploads the same files it checksums and the updater looks for", () => {
    const assets = workflow
      .match(/ASSETS: >-\n((?: {4}\S+\n)+)/)![1]
      .trim()
      .split(/\s+/);
    expect(assets).toContain("SHA256SUMS.txt");
    for (const target of RELEASE_TARGETS.filter((entry) => entry.platform !== "darwin")) {
      expect(assets).toContain(target.platform === "win32" ? target.asset : `${target.asset}.gz`);
    }
  });

  test("keeps what was written on the Releases page and does not rebuild a published draft", () => {
    expect(workflow).toContain('"[0-9]*"');
    expect(workflow).toContain("needs.plan.outputs.build == 'true'");
    expect(workflow).toContain("generate-notes");
  });
});
