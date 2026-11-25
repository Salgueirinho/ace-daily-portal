import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkParserHtml } from "../src/server/acevo.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "acevo");
const dailyHtml = readFileSync(join(FIXTURES, "daily-races.html"), "utf-8");
const eventHtml = readFileSync(join(FIXTURES, "event-27217.html"), "utf-8");

describe("checkParserHtml", () => {
  test("reports event and upcoming-row counts from the fixtures", () => {
    const health = checkParserHtml(dailyHtml, eventHtml);

    expect(health.ok).toBe(true);
    expect(health.events).toBe(5);
    expect(health.races).toBe(6);
    expect(health.eventId).toMatch(/^\d+$/);
    expect(health.error).toBeUndefined();
  });

  test("checks the daily page alone when no event page is supplied", () => {
    expect(checkParserHtml(dailyHtml)).toEqual({
      ok: true,
      events: 5,
      races: 0,
      eventId: expect.any(String),
    });
  });

  test("a renamed event card is stale, not an empty day", () => {
    const health = checkParserHtml(dailyHtml.replace(/class="event-card /g, 'class="event-card-v2 '), eventHtml);

    expect(health.ok).toBe(false);
    expect(health.stale).toBe(true);
    expect(health.error).toContain("no event cards");
  });

  test("renamed schedule rows are stale", () => {
    const health = checkParserHtml(dailyHtml, eventHtml.replace(/<tr id="race/g, '<tr id="schedule'));

    expect(health.ok).toBe(false);
    expect(health.stale).toBe(true);
    expect(health.error).toContain("schedule");
  });

  test("an empty daily page is healthy", () => {
    expect(checkParserHtml("<html><body><h1>Daily Racing</h1><p>No events today.</p></body></html>")).toEqual({
      ok: true,
      events: 0,
      races: 0,
    });
  });
});
