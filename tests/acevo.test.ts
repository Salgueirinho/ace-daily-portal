import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractRegisterFormDetails,
  fetchDailyRaces,
  invalidateEventPages,
  isSignedInHtml,
  mapStatus,
  ParserStaleError,
  parseDriverRatings,
  parseEventCards,
  parseEventRaces,
  parsePracticeServers,
  parseRaceServer,
  parseWithdrawUrl,
  rememberRegistrations,
} from "../src/server/acevo.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "acevo");
const dailyRacesHtml = readFileSync(join(FIXTURES, "daily-races.html"), "utf-8");
const eventHtml = readFileSync(join(FIXTURES, "event-27217.html"), "utf-8");
const registerFormHtml = readFileSync(join(FIXTURES, "register-form.html"), "utf-8");
const practiceServersHtml = readFileSync(join(FIXTURES, "practice-servers.html"), "utf-8");
const raceServerCountdownHtml = readFileSync(join(FIXTURES, "race-server-countdown.html"), "utf-8");
const raceServerLiveHtml = readFileSync(join(FIXTURES, "race-server-live.html"), "utf-8");
const raceServerCardHtml = readFileSync(join(FIXTURES, "race-server-card.html"), "utf-8");
const withdrawModalHtml = readFileSync(join(FIXTURES, "withdraw-modal.html"), "utf-8");
const registeredRowHtml = readFileSync(join(FIXTURES, "event-registered.html"), "utf-8");
const profileHeaderHtml = readFileSync(join(FIXTURES, "profile-header.html"), "utf-8");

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
      sessions: {
        practice: { value: 3, unit: "min" },
        qualifying: { value: 5, unit: "min" },
        race: { value: 20, unit: "min" },
      },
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

  test("keeps the register form address for the car picker", () => {
    const rows = parseEventRaces(
      registeredRowHtml,
      { ...GT4, eventId: "27217", description: "", conditions: "", thumbnail: "" },
      NOW,
    );
    const open = rows.find((r) => r.acevoRaceId === "301167");
    const mine = rows.find((r) => r.acevoRaceId === "301166");

    expect(open?.status).toBe("open");
    expect(open?.acevoRegisterFormPath).toContain("/user_championships/new");
    expect(mine?.status).toBe("registered");
    expect(mine?.acevoRegistrationPath).toBe("/user_championships/9876");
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
  const html = registerFormHtml;

  test("collects fields, cars and the selected car", () => {
    expect(extractRegisterFormDetails(html)).toEqual({
      fields: {
        authenticity_token: "token-123",
        "user_championship[agree]": "1",
        "user_championship[notes]": "hello",
        "user_championship[car_id]": "11",
        "user_championship[split]": "b",
        behavioral_disclaimer: "true",
      },
      cars: [
        { id: "10", name: "Porsche 911 GT3" },
        { id: "11", name: "BMW M4 GT4" },
      ],
      selectedCarId: "11",
    });
  });

  test("falls back to the first car when none is selected", () => {
    const noSelection = html.replace(" selected>BMW", ">BMW");
    expect(extractRegisterFormDetails(noSelection)?.selectedCarId).toBe("10");
  });

  test("returns null when acevo.gg changes the form", () => {
    expect(extractRegisterFormDetails('<form action="/other"></form>')).toBeNull();
  });
});

describe("parsePracticeServers", () => {
  test("reads names, passwords and de-duplicates the repeated sidebar", () => {
    expect(parsePracticeServers(practiceServersHtml)).toEqual([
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
    expect(parseRaceServer(raceServerCountdownHtml, NOW)).toEqual({
      server: null,
      opensAt: new Date(NOW + 120_000).toISOString(),
    });
  });

  test("a revealed server yields its join string and password", () => {
    expect(parseRaceServer(raceServerLiveHtml, NOW)).toEqual({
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

describe("parseWithdrawUrl", () => {
  test("finds the withdraw link in the confirmation modal", () => {
    expect(parseWithdrawUrl(withdrawModalHtml)).toBe("/user_championships/9876/withdraw");
  });

  test("a modal without the link (grid locked or signed out) is null", () => {
    expect(parseWithdrawUrl("<h2>Are you sure?</h2><button>Cancel</button>")).toBeNull();
  });
});

describe("fetchDailyRaces", () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
    invalidateEventPages();
  });

  test("every event page failing is an error, not an empty schedule", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/daily-races")
        ? new Response(dailyRacesHtml)
        : new Response("gone", { status: 404 })) as unknown as typeof fetch;

    const result = await fetchDailyRaces(null);
    expect(result.success).toBe(false);
    expect(result.races).toBeUndefined();
    expect(result.stale).toBeUndefined();
    expect(result.error).toContain("acevo.gg answered");
  });
});

describe("parseDriverRatings", () => {
  test("reads the grid rating, its rank and the safety rating from the header", () => {
    expect(parseDriverRatings(profileHeaderHtml)).toEqual({ grid: 3141, gridRank: "Gold", safety: 12.34 });
  });

  test("a signed-out page has no profile button", () => {
    expect(parseDriverRatings(dailyRacesHtml)).toBeNull();
  });

  test("renamed badges leave the ratings out instead of inventing numbers", () => {
    const renamed = profileHeaderHtml
      .replace("grid-rating", "grid-score")
      .replace('title="Safety Rating"', 'title="SR"');
    expect(parseDriverRatings(renamed)).toBeNull();
  });

  test("one unreadable badge keeps the other", () => {
    const noSafety = profileHeaderHtml.replace('title="Safety Rating"', 'title="Something else"');
    expect(parseDriverRatings(noSafety)).toEqual({ grid: 3141, gridRank: "Gold", safety: null });
  });
});

describe("fetchDailyRaces ratings", () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
    invalidateEventPages();
  });

  const signedInDaily = dailyRacesHtml.replace(/href="\/users\/auth\/steam"/g, 'href="/logout"') + profileHeaderHtml;

  test("signed in, the race-list fetch also returns the header ratings", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      new Response(String(input).endsWith("/daily-races") ? signedInDaily : eventHtml)) as unknown as typeof fetch;

    const result = await fetchDailyRaces({ authenticated: true, cookies: "session=fake" });
    expect(result.success).toBe(true);
    expect(result.ratings).toEqual({ grid: 3141, gridRank: "Gold", safety: 12.34 });
  });

  test("anonymous fetches never carry ratings", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      new Response(String(input).endsWith("/daily-races") ? dailyRacesHtml : eventHtml)) as unknown as typeof fetch;

    const result = await fetchDailyRaces(null);
    expect(result.success).toBe(true);
    expect(result.ratings).toBeNull();
  });
});

describe("a booked race going live", () => {
  // Synthetic rows (fake ids): the same race before and after its start.
  const meta = { ...GT4, eventId: "27217", description: "", conditions: "", thumbnail: "" };
  const START = "2026-11-25T18:00:00Z";
  const DURING = Date.parse("2026-11-25T18:05:00Z");
  const row = (statusClass: string, cell: string) =>
    `<table class="event-schedule-table"><tbody><tr id="race301166">` +
    `<td><span class="race-status ${statusClass}">x</span></td>` +
    `<td><time datetime="${START}">18:00</time></td><td>${cell}</td></tr></tbody></table>`;
  const link = '<a class="btn" href="/user_championships/9876">Server details</a>';

  afterEach(() => invalidateEventPages());

  test("a started row that still links to the registration stays yours", () => {
    const [race] = parseEventRaces(row("in_progress", link), meta, DURING);

    expect(race.status).toBe("registered");
    expect(race.acevoRegistrationPath).toBe("/user_championships/9876");
    expect(race.acevoRegisterFormPath).toBeUndefined();
  });

  test("the register form link is not mistaken for a registration", () => {
    const [race] = parseEventRaces(
      row("registration_available", '<a href="/user_championships/new?race_id=301166">Register</a>'),
      meta,
      Date.parse("2026-11-25T17:00:00Z"),
    );

    expect(race.status).toBe("open");
    expect(race.acevoRegistrationPath).toBeUndefined();
  });

  test("a started row with no trace of the registration is restored from the booked one", () => {
    const before = Date.parse("2026-11-25T17:50:00Z");
    rememberRegistrations(parseEventRaces(row("user_registered", link), meta, before), before);

    const live = parseEventRaces(row("in_progress", ""), meta, DURING);
    expect(live[0].status).toBe("in_progress");
    rememberRegistrations(live, DURING);

    expect(live[0].status).toBe("registered");
    expect(live[0].acevoRegistrationPath).toBe("/user_championships/9876");
  });

  test("a withdrawal forgets the registration", () => {
    const before = Date.parse("2026-11-25T17:00:00Z");
    rememberRegistrations(parseEventRaces(row("user_registered", link), meta, before), before);
    rememberRegistrations(parseEventRaces(row("registration_available", ""), meta, before), before);

    const live = parseEventRaces(row("in_progress", ""), meta, DURING);
    rememberRegistrations(live, DURING);
    expect(live[0].status).toBe("in_progress");
  });

  test("a race that has ended is not restored", () => {
    const before = Date.parse("2026-11-25T17:50:00Z");
    const after = Date.parse("2026-11-25T20:00:00Z");
    rememberRegistrations(parseEventRaces(row("user_registered", link), meta, before), before);

    const late = parseEventRaces(row("in_progress", ""), meta, after);
    rememberRegistrations(late, after);
    expect(late[0].status).toBe("in_progress");
  });
});

describe("race server on the current registration page", () => {
  test("reads the join string from the countdown card's COPY DETAILS button", () => {
    const info = parseRaceServer(raceServerCardHtml, NOW);

    expect(info.server).toEqual({ name: "Race server", password: "racepass", join: "join:192.0.2.10:9700|racepass" });
    expect(info.opensAt).toBeNull();
  });

  test("never takes the practice lobby's button for the race server", () => {
    const practiceOnly = raceServerCardHtml.replace(/data-value="join:192\.0\.2\.10[^"]*"/, 'data-value=""');
    const info = parseRaceServer(practiceOnly, NOW);

    expect(info.server).toBeNull();
  });
});

describe("session lengths", () => {
  test("reads practice, qualifying and race from each event card", () => {
    const events = parseEventCards(dailyRacesHtml);
    const gt4 = events.find((e) => e.series === "GT4 Super Sprint");
    const eifel = events.find((e) => e.series === "Fanatec Eifel Trophy");

    expect(gt4?.sessions).toEqual({
      practice: { value: 3, unit: "min" },
      qualifying: { value: 5, unit: "min" },
      race: { value: 20, unit: "min" },
    });
    expect(eifel?.sessions?.race).toEqual({ value: 3, unit: "laps" });
  });

  test("every race carries its event's sessions", () => {
    const meta = parseEventCards(dailyRacesHtml).find((e) => e.eventId === GT4.eventId)!;
    const races = parseEventRaces(eventHtml, meta, NOW);

    expect(races.length).toBeGreaterThan(0);
    expect(races.every((r) => r.sessions?.race?.value === 20)).toBe(true);
  });

  test("renamed session boxes leave the sessions out, not the race list", () => {
    const renamed = dailyRacesHtml.replace(/title-400/g, "title-big");
    const events = parseEventCards(renamed);

    expect(events.length).toBe(5);
    expect(events.every((e) => e.sessions === null)).toBe(true);
  });
});
