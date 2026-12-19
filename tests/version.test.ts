import { expect, test } from "bun:test";
import { compareVersions } from "../src/server/version.ts";

test("compareVersions orders releases and ignores the v and suffixes", () => {
  expect(compareVersions("v0.3.0", "0.2.9")).toBe(1);
  expect(compareVersions("0.2.0", "v0.2.0")).toBe(0);
  expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
  expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBe(0);
});
