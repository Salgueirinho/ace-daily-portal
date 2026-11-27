/**
 * Selector contract: every selector acevo.ts uses must still match a committed fixture.
 *
 * The parser tests prove the current markup parses. This goes one level down: if a class
 * name or attribute drifts out of a fixture (or a new selector is added without one), the
 * failing test names the exact selector instead of the race list quietly going empty.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "node-html-parser";
import { ACEVO_SELECTORS } from "../src/server/acevo.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "acevo");

/** Which committed fixture(s) prove each group. Add the page you rely on, not every page. */
const FIXTURE_GROUPS: Record<keyof typeof ACEVO_SELECTORS, string[]> = {
  daily: ["daily-races.html", "daily-hidden.html"],
  profile: ["profile-header.html"],
  event: [
    "event-27217.html",
    "event-registered.html",
    "practice-servers.html",
    "race-server-countdown.html",
    "race-server-live.html",
    "race-server-card.html",
  ],
  history: ["driver-results.html"],
  classification: ["event-results.html"],
  standings: ["event-standings.html"],
  form: ["register-form.html"],
  registration: ["event-registered.html", "withdraw-modal.html"],
};

const docs = new Map<string, ReturnType<typeof parse>>();

function fixture(name: string) {
  let doc = docs.get(name);
  if (!doc) {
    doc = parse(readFileSync(join(FIXTURES, name), "utf-8"));
    docs.set(name, doc);
  }
  return doc;
}

/** Function selectors take the value the parser passes; try the realistic ones. */
function expand(group: keyof typeof ACEVO_SELECTORS, selector: unknown): string[] {
  if (typeof selector !== "function") {
    return [selector as string];
  }
  return group === "event" ? [selector("name"), selector("password")] : [selector("301166")];
}

describe("acevo.gg selector contract", () => {
  for (const group of Object.keys(ACEVO_SELECTORS) as (keyof typeof ACEVO_SELECTORS)[]) {
    for (const [name, selector] of Object.entries(ACEVO_SELECTORS[group])) {
      test(`${group}.${name} matches a fixture`, () => {
        const files = FIXTURE_GROUPS[group];
        const missing = expand(group, selector).filter(
          (css) => !files.some((file) => fixture(file).querySelectorAll(css).length > 0),
        );

        expect(missing).toEqual([]);
      });
    }
  }

  test("every group names at least one fixture", () => {
    for (const group of Object.keys(ACEVO_SELECTORS) as (keyof typeof ACEVO_SELECTORS)[]) {
      expect(FIXTURE_GROUPS[group].length).toBeGreaterThan(0);
    }
  });

  test("no parser selector bypasses the contract", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "server", "acevo.ts"), "utf-8");

    expect(source).not.toMatch(/querySelector(?:All)?\(\s*(?:"[^"]*"|'[^']*'|`[^`$]*`)/);
  });
});
