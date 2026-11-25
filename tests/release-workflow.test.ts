import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    expect(workflow).toContain("--target $GITHUB_SHA");
    expect(workflow).toContain("gh release upload");
  });
});
