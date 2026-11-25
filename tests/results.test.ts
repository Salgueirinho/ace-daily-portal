import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ParserStaleError,
  parseDriverResults,
  parseRaceClassification,
  parseSeriesStandings,
} from "../src/server/acevo.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "acevo");
const historyHtml = readFileSync(join(FIXTURES, "driver-results.html"), "utf-8");
const classificationHtml = readFileSync(join(FIXTURES, "event-results.html"), "utf-8");
const standingsHtml = readFileSync(join(FIXTURES, "event-standings.html"), "utf-8");

// These fixtures are synthetic: the real history page only exists for a signed-in account,
// so it must never be committed. Keep the selectors in step with acevo.gg instead.

describe("parseDriverResults", () => {
  const page = parseDriverResults(historyHtml);

  test("reads the history rows and their links", () => {
    expect(page.results).toHaveLength(3);
    expect(page.results[0]).toEqual({
      id: "27217:301165:160574",
      position: 1,
      positionText: "1st",
      date: "2026-11-23T18:40:00Z",
      round: "Week 52 · Race 15",
      series: "GT4 Super Sprint",
      eventId: "27217",
      raceId: "301165",
      classId: "160574",
      resultsPath: "/events/27217/results?filter_class_id=160574&race_id=301165",
      externalUrl:
        "https://www.thesimgrid.com/championships/27217/races/301165/performances/leaderboard?filter_class_id=160574",
    });
  });

  test("keeps every finish and finds the next page", () => {
    expect(page.results.map((result) => [result.position, result.positionText])).toEqual([
      [1, "1st"],
      [5, "5th"],
      [12, "12th"],
    ]);
    expect(page.nextPage).toBe(2);
  });

  test("a last page without a next link ends the list", () => {
    const last = historyHtml.replace(/rel="next"[^>]*href="[^"]+"/, "");
    expect(parseDriverResults(last).nextPage).toBeNull();
  });
});

describe("parseRaceClassification", () => {
  const classification = parseRaceClassification(classificationHtml, {
    eventId: "27217",
    raceId: "301165",
    classId: "160574",
  });

  test("reads the event header from the page and sidebar", () => {
    expect(classification.series).toBe("GT4 Super Sprint");
    expect(classification.track).toBe("Imola - GP");
    expect(classification.carClass).toBe("GT4");
  });

  test("reads every driver's result", () => {
    expect(classification.rows).toHaveLength(2);
    expect(classification.rows[0]).toEqual({
      position: 1,
      positionText: "1",
      driver: "Alex Testdriver",
      driverId: "111",
      vehicle: "Porsche 718 Cayman GT4 Clubsport - GT4",
      laps: 11,
      bestLap: "01:48.801",
      raceTime: "20:07.618",
      gridRating: 2808,
      safetyRating: "38.56",
      cleanVotes: 5,
      crashyVotes: 0,
      points: 62,
    });
  });

  test("does not mistake the SR/PP deltas for points", () => {
    expect(classification.rows[1].points).toBe(60);
    expect(classification.rows[1].bestLap).toBe("01:47.715");
    expect(classification.rows[1].cleanVotes).toBe(2);
    expect(classification.rows[1].crashyVotes).toBe(1);
  });
});

describe("parseSeriesStandings", () => {
  const standings = parseSeriesStandings(standingsHtml, {
    eventId: "27217",
    classId: "160574",
    page: 1,
  });

  test("reads the round labels and the season table", () => {
    expect(standings.rounds).toEqual(["R1", "R2"]);
    expect(standings.rows).toHaveLength(2);
    expect(standings.nextPage).toBe(2);
  });

  test("reads a full row", () => {
    expect(standings.rows[0]).toEqual({
      position: 1,
      driver: "Alex Testdriver",
      driverId: "111",
      gridRating: 3943,
      safetyRating: "99.60",
      rounds: [
        { position: 2, points: 68 },
        { position: 4, points: 61 },
      ],
      points: 129,
    });
  });

  test("a missed round is null, not zero", () => {
    expect(standings.rows[1].rounds).toEqual([
      { position: null, points: null },
      { position: 6, points: 50 },
    ]);
    expect(standings.rows[1].points).toBe(50);
  });
});

describe("stale markup", () => {
  const renamed = (selector: string, html: string) => html.split(selector).join(selector + "-v2");

  test("a classification page without the results table says the parser is stale", () => {
    expect(() => parseRaceClassification(renamed("table-results", classificationHtml))).toThrow(ParserStaleError);
  });

  test("a standings page without the results table says the parser is stale", () => {
    expect(() => parseSeriesStandings(renamed("table-results", standingsHtml))).toThrow(ParserStaleError);
  });
});
