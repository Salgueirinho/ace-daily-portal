import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractRegisterFormDetails,
  isSignedInHtml,
  mapStatus,
  ParserStaleError,
  parseEventCards,
  parseEventRaces,
  parsePracticeServers,
  parseRaceServer,
} from "../src/server/acevo.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "acevo");
const dailyRacesHtml = readFileSync(join(FIXTURES, "daily-races.html"), "utf-8");
const eventHtml = readFileSync(join(FIXTURES, "event-27217.html"), "utf-8");

// Fixed instant: the fixtures contain real, absolute session times. Without this the
// statuses would drift as the capture ages.
const NOW = Date.parse("2026-11-23T12:00:00Z");

const GT4 = {
  eventId: "27217",
  series: "GT4 Super Sprint",
  carClass: "GT4",
  track: "Imola",
  trackLayout: "GP",
};

describe("parseEventCards", () => {
  test("reads every event card from the daily-races fixture", () => {
    const events = parseEventCards(dailyRacesHtml);

    expect(events.length).toBe(5);
    expect(new Set(events.map((e) => e.eventId)).size).toBe(5);

    for (const event of events) {
      expect(event.eventId).toMatch(/^\d+$/);
      expect(event.series.length).toBeGreaterThan(0);
      expect(event.carClass.length).toBeGreaterThan(0);
      expect(event.track.length).toBeGreaterThan(0);
      expect(event.thumbnail).toMatch(/^https?:\/\//);
    }
  });

  test("extracts a known card's fields", () => {
    const gt4 = parseEventCards(dailyRacesHtml).find((e) => e.eventId === GT4.eventId);

    expect(gt4).toEqual({
      eventId: "27217",
      series: "GT4 Super Sprint",
      description: "Jump into one of Amateur racing's most accessible classes, GT4!",
      carClass: "GT4",
      track: "Imola",
      trackLayout: "GP",
      conditions: "Cloudy No Pitstops",
      thumbnail: "https://cdn.thesimgrid.com/lkp98bnntbfn2a9byzixs95hnasl",
    });
  });

  test("an event link without an event card is a stale parser, not an empty day", () => {
    const renamed = dailyRacesHtml.replace(/class="event-card /g, 'class="event-card-v2 ');

    expect(() => parseEventCards(renamed)).toThrow(ParserStaleError);
  });

  test("a genuinely empty list stays empty", () => {
    expect(parseEventCards("<html><body><h1>Daily Racing</h1><p>No events today.</p></body></html>")).toEqual([]);
  });
});

describe("parseEventRaces", () => {
  const meta = parseEventCards(dailyRacesHtml).find((e) => e.eventId === GT4.eventId)!;
  const races = parseEventRaces(eventHtml, meta, NOW);

  test("keeps upcoming races and drops finished ones", () => {
    // The fixture has 8 rows: 6 registration_available, 2 results_published.
    expect(races.length).toBe(6);
    expect(races.every((r) => r.status === "open")).toBe(true);
  });

  test("builds composite ids and ISO times", () => {
    const first = races[0];

    expect(first.id).toBe("acevo-27217-301166");
    expect(first.startTime).toBe("2026-11-23T19:20:00.000Z");
    expect(first.registrationOpens).toBe("2026-11-23T15:20:00.000Z");
    expect(first.registrationCloses).toBe("2026-11-23T19:19:30.000Z");
    expect(first.durationMinutes).toBe(28);
    expect(first.registeredCount).toBe(8);
  });

  test("carries the event metadata onto every race", () => {
    for (const race of races) {
      expect(race.series).toBe(GT4.series);
      expect(race.carClass).toBe(GT4.carClass);
      expect(race.track).toBe(GT4.track);
      expect(race.trackLayout).toBe(GT4.trackLayout);
      expect(race.acevoEventId).toBe(GT4.eventId);
      expect(race.acevoRaceId).toMatch(/^\d+$/);
      expect(race.description).toBe(meta.description);
    }
  });

  test("leaves fields acevo.gg does not publish at their empty defaults", () => {
    const first = races[0];

    // These are typed but never populated; a change here means the scraper grew a feature.
    expect(first.car).toBe("");
    expect(first.splits).toBe(0);
    expect(first.maxEntries).toBe(0);
    expect(first.gridRatingMin).toBe(0);
    expect(first.gridRatingMax).toBe(0);
    expect(first.registeredSplit).toBeNull();
    expect(first.raceServer).toBeNull();
    // Anonymous pages get no practice-server details (login-only), so the list is empty.
    expect(first.practiceServers).toEqual([]);
  });

  test("race rows under a schedule table without readable rows are a stale parser", () => {
    const renamed = eventHtml.replace(/<tr id="race/g, '<tr id="schedule');

    expect(renamed).toContain("race_id=");
    expect(() => parseEventRaces(renamed, meta, NOW)).toThrow(ParserStaleError);
  });

  test("rows that are all finished are an empty list, not a stale parser", () => {
    const finished = eventHtml.replace(/registration_available/g, "results_published");

    expect(parseEventRaces(finished, meta, NOW)).toEqual([]);
  });
});

describe("mapStatus", () => {
  const start = Date.parse("2026-11-23T19:20:00Z");

  const cases: Array<[string, string]> = [
    ["race-status user_registered", "registered"],
    ["race-status registration_available", "open"],
    ["race-status window_not_yet_open", "scheduled"],
    ["race-status race_complete", "drop"],
    ["race-status results_published", "drop"],
    ["race-status cancelled", "drop"],
  ];

  for (const [statusClass, expected] of cases) {
    test(`${statusClass} -> ${expected}`, () => {
      expect(mapStatus(statusClass, start, start - 60_000)).toBe(expected as never);
    });
  }

  test("closed/started/unknown statuses are decided by the clock", () => {
    for (const statusClass of ["window_closed", "started", "something_new"]) {
      expect(mapStatus(statusClass, start, start - 60_000)).toBe("closed");
      expect(mapStatus(statusClass, start, start + 60_000)).toBe("in_progress");
    }
  });
});

describe("isSignedInHtml", () => {
  test("a login link means signed out", () => {
    expect(isSignedInHtml('<a href="/users/auth/steam">Login</a>')).toBe(false);
  });

  test("its absence means signed in", () => {
    expect(isSignedInHtml('<a href="/users/logout">Log out</a>')).toBe(true);
  });
});

describe("extractRegisterFormDetails", () => {
  const html = `
    <form action="/user_championships">
      <input type="hidden" name="authenticity_token" value="token-123">
      <input type="checkbox" name="user_championship[agree]" value="1" checked>
      <input type="checkbox" name="user_championship[unchecked]" value="1">
      <input type="text" name="user_championship[notes]" value="hello">
      <input type="submit" value="Register">
      <select name="user_championship[car_id]">
        <option value="10">Porsche 911 GT3</option>
        <option value="11" selected>BMW M4 GT4</option>
      </select>
      <select name="user_championship[split]">
        <option value="a">Split A</option>
        <option value="b" selected>Split B</option>
      </select>
    </form>`;

  test("collects fields, cars and the selected car", () => {
    expect(extractRegisterFormDetails(html)).toEqual({
      fields: {
        authenticity_token: "token-123",
        "user_championship[agree]": "1",
        "user_championship[notes]": "hello",
        "user_championship[car_id]": "11",
        "user_championship[split]": "b",
      },
      cars: [
        { id: "10", name: "Porsche 911 GT3" },
        { id: "11", name: "BMW M4 GT4" },
      ],
      selectedCarId: "11",
    });
  });

  test("falls back to the first car when none is selected", () => {
    const noSelection = html.replace(' selected>BMW', '>BMW');
    expect(extractRegisterFormDetails(noSelection)?.selectedCarId).toBe("10");
  });

  test("returns null when acevo.gg changes the form", () => {
    expect(extractRegisterFormDetails('<form action="/other"></form>')).toBeNull();
  });
});

describe("parsePracticeServers", () => {
  test("reads names, passwords and de-duplicates the repeated sidebar", () => {
    const button = (join: string, extraClass = "") =>
      `<button class="copy-to-clipboard ${extraClass}" data-value="${join}"></button>`;

    const html = `
      <div><dl><dd class="ff-code">GT4 Practice</dd></dl>${button("join:1.2.3.4:9000|alpha")}</div>
      <div><dl><dd class="ff-code">GT4 Practice</dd></dl>${button("join:1.2.3.4:9000|alpha")}</div>
      <li><span>Second lobby</span>${button("join:5.6.7.8:9001|beta")}</li>
      <div>${button("join:9.9.9.9:9002|race", "seasons-split-1-server-details")}</div>
      <div>${button("https://not-a-join-string")}</div>`;

    expect(parsePracticeServers(html)).toEqual([
      { name: "GT4 Practice", password: "alpha", join: "join:1.2.3.4:9000|alpha" },
      { name: "Second lobby", password: "beta", join: "join:5.6.7.8:9001|beta" },
    ]);
  });

  test("the anonymous fixture exposes no server details", () => {
    expect(parsePracticeServers(eventHtml)).toEqual([]);
  });
});

describe("parseRaceServer", () => {
  test("a countdown yields opensAt instead of a server", () => {
    const html = `
      <div class="seasons-split-1-server-details" data-value=""></div>
      <span class="seasons-split-1-server-name"><span data-countdown-target="120" data-unit="minutes">2:00</span></span>
      <span class="seasons-split-1-server-password"><span data-countdown-target="120" data-unit="minutes">2:00</span></span>
      <div data-countdown-target="120"></div>`;

    expect(parseRaceServer(html, NOW)).toEqual({
      server: null,
      opensAt: new Date(NOW + 120_000).toISOString(),
    });
  });

  test("a revealed server yields its join string and password", () => {
    const html = `
      <button class="seasons-split-1-server-details copy-to-clipboard"
        data-value="join:31.44.44.14:9623|901757"></button>
      <span class="seasons-split-1-server-name">GT4 Race Server</span>
      <span class="seasons-split-1-server-password">901757</span>`;

    expect(parseRaceServer(html, NOW)).toEqual({
      server: {
        name: "GT4 Race Server",
        password: "901757",
        join: "join:31.44.44.14:9623|901757",
      },
      opensAt: null,
    });
  });

  test("an empty page reports neither", () => {
    expect(parseRaceServer("<div></div>", NOW)).toEqual({ server: null, opensAt: null });
  });
});
