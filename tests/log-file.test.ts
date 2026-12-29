import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendLog } from "../src/server/log-file.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("rotates the log once it reaches the limit, keeping one previous file", () => {
  const dir = mkdtempSync(join(tmpdir(), "dp-log-"));
  dirs.push(dir);
  const file = join(dir, "companion.log");
  const first = `${"a".repeat(20)}\n`;

  appendLog(file, first, 10);
  expect(readFileSync(file, "utf-8")).toBe(first);

  appendLog(file, "next\n", 10);
  expect(readFileSync(file, "utf-8")).toBe("next\n");
  expect(readFileSync(`${file}.1`, "utf-8")).toBe(first);

  // Still under the limit: appended to the current file, previous one untouched.
  appendLog(file, "more\n", 10);
  expect(readFileSync(file, "utf-8")).toBe("next\nmore\n");
  expect(readFileSync(`${file}.1`, "utf-8")).toBe(first);
});
