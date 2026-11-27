/**
 * UI smoke tests: the real portal.js and dailyportal.js, evaluated in happy-dom against
 * fake transports. These cover the wiring between markup, the server responses and the
 * in-game loader API; they are not pixel tests.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

const PORTAL_JS = readFileSync(join(import.meta.dir, "..", "src", "ui", "app", "portal.js"), "utf-8");
const ADAPTER_JS = readFileSync(join(import.meta.dir, "..", "src", "ui", "ingame", "dailyportal.js"), "utf-8");

const race = {
  id: "acevo-27217-301166",
  series: "GT4 Super Sprint",
  car: "",
  description: "Daily GT4 racing",
  carClass: "GT4",
  track: "Imola",
  trackLayout: "GP",
  conditions: "Cloudy",
  startTime: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  registrationOpens: "",
  registrationCloses: "",
  durationMinutes: 28,
  splits: 0,
  registeredSplit: null,
  gridRatingMin: 0,
  gridRatingMax: 0,
  registeredCount: 8,
  maxEntries: 0,
  status: "open",
  practiceServers: [],
  raceServer: null,
  thumbnail: "",
  acevoEventId: "27217",
  acevoRaceId: "301166",
};

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

/** A race for the behavioural tests, with the fields the UI reads. */
function makeRace(overrides: Record<string, unknown> = {}) {
  return { ...race, ...overrides };
}

function mountPortal(win: Window, options: { transport?: any; env?: string } = {}) {
  const DP = (win as unknown as { DailyPortal: any }).DailyPortal;
  const root = win.document.createElement("div");
  win.document.body.appendChild(root);
  const portal = DP.mount(root, {
    transport: options.transport ?? DP.httpTransport("http://portal.test"),
    env: options.env ?? "browser",
  });
  return { root, portal };
}

function makeWindow() {
  return new Window({ url: "http://127.0.0.1:41920/" });
}

interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
}

function evaluatePortal(win: Window, routes: Record<string, unknown>, calls: FetchCall[] = []) {
  const fetchStub = (url: string, init?: { method?: string; body?: string }) => {
    const path = String(url).replace("http://portal.test", "");
    calls.push({
      url: path,
      method: (init && init.method) || "GET",
      body: init && init.body ? JSON.parse(init.body) : undefined,
    });
    const body = routes[path] ?? { success: false, error: "not found" };
    return Promise.resolve({ json: () => Promise.resolve(body) });
  };
  const fn = new Function(
    "window",
    "document",
    "localStorage",
    "fetch",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    PORTAL_JS,
  );
  fn(win, win.document, win.localStorage, fetchStub, setTimeout, clearTimeout, setInterval, clearInterval);
  return win;
}

describe("portal.js in a DOM", () => {
  test("renders the race list and copies diagnostics from the footer", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [race], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: false } },
        "/api/update": { success: true, data: null },
        "/api/diagnostics/copy": { success: true, data: { copied: true, file: "/tmp/diagnostics.txt" } },
      },
      calls,
    );

    const root = win.document.createElement("div");
    win.document.body.appendChild(root);
    const portal = (win as unknown as { DailyPortal: any }).DailyPortal.mount(root, {
      transport: (win as unknown as { DailyPortal: any }).DailyPortal.httpTransport("http://portal.test"),
      env: "browser",
    });
    await flush();

    expect(root.innerHTML).toContain("DAILY PORTAL");
    expect(root.innerHTML).toContain("GT4 Super Sprint");
    expect(root.innerHTML).toContain("8 DRIVERS");

    const button = root.querySelector('[data-action="diagnostics"]') as unknown as HTMLElement | null;
    expect(button).not.toBeNull();
    button!.click();
    await flush();

    expect(calls.some((call) => call.url === "/api/diagnostics/copy" && call.method === "POST")).toBe(true);
    expect(root.innerHTML).toContain("Diagnostics copied");
    portal.destroy();
  });

  test("a stale-markup response shows the banner and the diagnostics action", async () => {
    const win = makeWindow();
    evaluatePortal(win, {
      "/api/daily-races": {
        success: false,
        stale: true,
        error:
          "acevo.gg's daily races page no longer looks the way the portal expects (event links but no event cards).",
      },
      "/auth/status": { success: true, data: { authenticated: false } },
      "/api/update": { success: true, data: null },
    });

    const root = win.document.createElement("div");
    win.document.body.appendChild(root);
    const portal = (win as unknown as { DailyPortal: any }).DailyPortal.mount(root, {
      transport: (win as unknown as { DailyPortal: any }).DailyPortal.httpTransport("http://portal.test"),
      env: "browser",
    });
    await flush();

    expect(root.innerHTML).toContain("ACEVO.GG CHANGED");
    expect(root.querySelector('.dp-banner [data-action="diagnostics"]')).not.toBeNull();
    expect(root.innerHTML).not.toContain("CAN'T REACH THE COMPANION");
    portal.destroy();
  });
});

function evaluateAdapter(win: Window, bridge: unknown, settingsValues: Record<string, unknown>) {
  let attach: ((root: any) => any) | null = null;
  let detach: ((st: any) => void) | null = null;
  let keyHandler: (() => void) | null = null;
  const writes: unknown[] = [];
  let mountOptions: any = null;
  let visible: boolean | null = null;
  let destroyed = false;

  const me = {
    name: "dailyportal",
    base: "",
    log: () => {},
    mount: (onAttach: (root: any) => any, onDetach: (st: any) => void) => {
      attach = onAttach;
      detach = onDetach;
    },
  };

  (win as any).ACEUIAppLoader = {
    page: "menu.html",
    HUD_PAGE: "hud.html",
    app: () => me,
    otherButton: () => false,
    keys: {
      bind: (_getKey: () => string, handler: () => void) => {
        keyHandler = handler;
        return () => {};
      },
    },
    settings: {
      define: (_name: string, options: unknown[]) => options,
      get: (_name: string, key: string) => settingsValues[key],
      onChange: () => () => {},
      set: () => {},
    },
    persist: {
      writeStore: (_key: string, value: unknown) => {
        writes.push(value);
        return true;
      },
    },
    scroll: { attach: () => ({ sync: () => {}, detach: () => {} }) },
  };

  (win as any).DailyPortal = {
    mount: (root: any, options: any) => {
      mountOptions = options;
      root.innerHTML = '<div class="fake-portal"></div>';
      return {
        visible: (on: boolean) => {
          visible = on;
        },
        destroy: () => {
          destroyed = true;
        },
        refresh: () => {},
      };
    },
  };

  class FakeXHR {
    url = "";
    status = 0;
    responseText = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    open(_method: string, url: string) {
      this.url = url;
    }
    send() {
      const self = this;
      setTimeout(() => {
        self.status = 200;
        self.responseText = JSON.stringify(bridge);
        if (self.onload) self.onload();
      }, 0);
    }
  }

  const fn = new Function(
    "window",
    "document",
    "localStorage",
    "XMLHttpRequest",
    "ACEUIAppLoader",
    "DailyPortal",
    ADAPTER_JS,
  );
  fn(win, win.document, win.localStorage, FakeXHR, (win as any).ACEUIAppLoader, (win as any).DailyPortal);

  return {
    attach: () => attach,
    detach: () => detach,
    keyHandler: () => keyHandler,
    writes,
    mountOptions: () => mountOptions,
    visible: () => visible,
    destroyed: () => destroyed,
  };
}

describe("portal.js flows", () => {
  const click = (root: any, selector: string) => {
    const el = root.querySelector(selector) as unknown as HTMLElement | null;
    expect(el).not.toBeNull();
    el!.click();
    return el!;
  };

  test("filters narrow the list by phase and car class, and survive a reload", async () => {
    const win = makeWindow();
    const gt4 = makeRace({ id: "r-gt4", series: "GT4 Super Sprint", carClass: "GT4" });
    const gt3 = makeRace({
      id: "r-gt3",
      series: "GT3 Sprint",
      carClass: "GT3",
      startTime: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    });
    const later = makeRace({
      id: "r-later",
      series: "GT4 Night Race",
      carClass: "GT4",
      status: "scheduled",
      registrationOpens: new Date(Date.now() + 4 * 3_600_000).toISOString(),
      startTime: new Date(Date.now() + 5 * 3_600_000).toISOString(),
    });
    evaluatePortal(win, {
      "/api/daily-races": { success: true, data: [gt4, gt3, later], at: Date.now() },
      "/auth/status": { success: true, data: { authenticated: false } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    const list = () => root.querySelector(".dp-list") as unknown as HTMLElement;
    expect(list().innerHTML).toContain("GT4 Super Sprint");
    expect(list().innerHTML).toContain("GT3 Sprint");
    expect(list().innerHTML).toContain("GT4 Night Race");

    // Counts come from the clock, not the server's status: two races are open right now.
    const filters = root.querySelector(".dp-filters") as unknown as HTMLElement;
    expect(filters.innerHTML).toContain('ALL<span class="dp-seg-count">3</span>');
    expect(filters.innerHTML).toContain('OPEN<span class="dp-seg-count">2</span>');

    click(root, '[data-action="filter"][data-value="open"]');
    expect(list().innerHTML).toContain("GT4 Super Sprint");
    expect(list().innerHTML).not.toContain("GT4 Night Race");
    expect(JSON.parse(win.localStorage.getItem("dailyportal.prefs")!).filter).toBe("open");

    click(root, '[data-action="class"][data-value="GT3"]');
    expect(list().innerHTML).toContain("GT3 Sprint");
    expect(list().innerHTML).not.toContain("GT4 Super Sprint");
    expect(JSON.parse(win.localStorage.getItem("dailyportal.prefs")!).classFilter).toBe("GT3");

    // Nothing is booked: the empty state explains it and offers a way back.
    click(root, '[data-action="filter"][data-value="mine"]');
    expect(list().innerHTML).toContain("NOTHING BOOKED YET");
    click(root, '[data-action="clear-filters"]');
    expect(list().innerHTML).toContain("GT4 Night Race");
    expect(JSON.parse(win.localStorage.getItem("dailyportal.prefs")!).classFilter).toBe("");
  });

  test("selecting a race fills the detail panel and the selection highlight", async () => {
    const win = makeWindow();
    evaluatePortal(win, {
      "/api/daily-races": { success: true, data: [makeRace({ series: "GT4 Super Sprint" })], at: Date.now() },
      "/auth/status": { success: true, data: { authenticated: false } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    click(root, '.dp-row[data-action="select"]');
    const row = root.querySelector('.dp-row[data-action="select"]') as unknown as HTMLElement;
    const side = root.querySelector(".dp-side") as unknown as HTMLElement;

    expect(row.className).toContain("is-selected");
    expect(side.querySelector(".dp-detail-title")!.textContent).toBe("GT4 Super Sprint");
    expect(side.innerHTML).toContain("STARTS IN");
    expect(side.innerHTML).toContain("8");
  });

  test("register asks for a car and only posts after confirmation", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    const registerPath = `/api/daily-races/${race.id}/register`;
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [makeRace()], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
        "/api/update": { success: true, data: null },
        [`/api/daily-races/${race.id}/register-form`]: {
          success: true,
          data: {
            cars: [
              { id: "car-1", name: "Porsche 718 Cayman GT4" },
              { id: "car-2", name: "BMW M4 GT4" },
            ],
            selectedCarId: "car-1",
          },
        },
        [registerPath]: { success: true, data: { registered: true } },
      },
      calls,
    );
    const { root } = mountPortal(win);
    await flush();

    // Reading the detail panel warmed the form, so opening the picker is instant.
    const formPath = `/api/daily-races/${race.id}/register-form`;
    expect(calls.filter((call) => call.url === formPath && call.method === "GET").length).toBe(1);

    click(root, '.dp-row [data-action="register"]');
    await flush();

    const modal = root.querySelector(".dp-modal") as unknown as HTMLElement;
    expect(modal.className).toContain("is-open");
    expect(modal.innerHTML).toContain("CHOOSE YOUR CAR");
    expect(modal.innerHTML).toContain("BMW M4 GT4");
    // Opening the form is a read. Registering is never a side effect of that read.
    expect(calls.some((call) => call.url === registerPath && call.method === "POST")).toBe(false);
    expect(calls.filter((call) => call.url === formPath && call.method === "GET").length).toBe(1);

    click(root, '[data-action="pick-car"][data-id="car-2"]');
    expect(
      (root.querySelector('[data-action="pick-car"][data-id="car-2"]') as unknown as HTMLElement).className,
    ).toContain("is-selected");
    click(root, '[data-action="confirm-register"]');
    await flush();

    const posted = calls.find((call) => call.url === registerPath && call.method === "POST");
    expect(posted).toBeDefined();
    expect(posted!.body).toEqual({ carId: "car-2" });
    expect(modal.className).not.toContain("is-open");
    expect((root.querySelector(".dp-toasts") as unknown as HTMLElement).innerHTML).toContain("on the grid");
  });

  test("a failed registration is reported and leaves the race actionable", async () => {
    const win = makeWindow();
    const registerPath = `/api/daily-races/${race.id}/register`;
    evaluatePortal(win, {
      "/api/daily-races": { success: true, data: [makeRace()], at: Date.now() },
      "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
      "/api/update": { success: true, data: null },
      [`/api/daily-races/${race.id}/register-form`]: {
        success: true,
        data: { cars: [{ id: "car-1", name: "Porsche 718 Cayman GT4" }], selectedCarId: "car-1" },
      },
      [registerPath]: { success: false, error: "Registration closed" },
    });
    const { root } = mountPortal(win);
    await flush();

    click(root, '.dp-row [data-action="register"]');
    await flush();
    click(root, '[data-action="confirm-register"]');
    await flush();

    expect((root.querySelector(".dp-toasts") as unknown as HTMLElement).innerHTML).toContain("Registration closed");
    // The busy flag is cleared, so the row offers REGISTER again instead of PROCESSING.
    expect(root.querySelector('.dp-row [data-action="register"]')).not.toBeNull();
    expect((root.querySelector(".dp-list") as unknown as HTMLElement).innerHTML).not.toContain("PROCESSING");
  });

  test("registering while signed out opens sign-in instead of the car list", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [makeRace()], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: false } },
        "/api/update": { success: true, data: null },
      },
      calls,
    );
    const { root } = mountPortal(win);
    await flush();

    click(root, '.dp-row [data-action="register"]');
    await flush();

    const modal = root.querySelector(".dp-modal") as unknown as HTMLElement;
    expect(modal.className).toContain("dp-modal--login");
    expect(modal.innerHTML).toContain("SIGN IN WITH STEAM");
    expect(calls.some((call) => call.url.endsWith("/register-form"))).toBe(false);
  });

  test("withdraw asks first, then posts and confirms", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    const withdrawPath = `/api/daily-races/${race.id}/withdraw`;
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [makeRace({ status: "registered" })], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
        "/api/update": { success: true, data: null },
        [withdrawPath]: { success: true, data: { registered: false } },
      },
      calls,
    );
    const { root } = mountPortal(win);
    await flush();

    expect((root.querySelector(".dp-hero") as unknown as HTMLElement).innerHTML).toContain("YOU'RE ON THE GRID");
    click(root, '.dp-row [data-action="withdraw"]');
    const modal = root.querySelector(".dp-modal") as unknown as HTMLElement;
    expect(modal.className).toContain("dp-modal--withdraw");
    expect(modal.innerHTML).toContain("WITHDRAW?");
    expect(calls.some((call) => call.url === withdrawPath)).toBe(false);

    click(root, '[data-action="confirm-withdraw"]');
    await flush();

    expect(calls.some((call) => call.url === withdrawPath && call.method === "POST")).toBe(true);
    expect((root.querySelector(".dp-toasts") as unknown as HTMLElement).innerHTML).toContain("Withdrew from");
  });

  test("the race server shows without its password", async () => {
    const win = makeWindow();
    evaluatePortal(win, {
      "/api/daily-races": {
        success: true,
        data: [
          makeRace({
            status: "registered",
            raceServer: { name: "GT4 Race Server", password: "901757", join: "join:31.44.44.14:9623|901757" },
          }),
        ],
        at: Date.now(),
      },
      "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    const side = (root.querySelector(".dp-side") as unknown as HTMLElement).innerHTML;
    expect(side).toContain("GT4 Race Server");
    expect(side).not.toContain("PASSWORD");
    expect(side).not.toContain("901757");
  });

  test("withdrawal is closed once the grid is locked", async () => {
    const win = makeWindow();
    evaluatePortal(win, {
      "/api/daily-races": {
        success: true,
        data: [
          makeRace({
            status: "registered",
            registrationCloses: new Date(Date.now() - 60_000).toISOString(),
          }),
        ],
        at: Date.now(),
      },
      "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    expect((root.querySelector(".dp-side") as unknown as HTMLElement).innerHTML).toContain("GRID LOCKED");
    expect(root.querySelector('[data-action="withdraw"]')).toBeNull();
  });

  test("the car picker moves with a controller and A picks a car", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    const pad = { id: "test pad", buttons: [] as Array<{ pressed: boolean }>, axes: [0, 0, 0, 0] };
    for (let i = 0; i < 16; i++) {
      pad.buttons.push({ pressed: false });
    }
    (win.navigator as unknown as { getGamepads: () => unknown[] }).getGamepads = () => [pad];

    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [makeRace()], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
        "/api/update": { success: true, data: null },
        [`/api/daily-races/${race.id}/register-form`]: {
          success: true,
          data: {
            cars: [
              { id: "car-1", name: "Porsche 718 Cayman GT4" },
              { id: "car-2", name: "BMW M4 GT4" },
            ],
            selectedCarId: "car-1",
          },
        },
      },
      calls,
    );
    const { root } = mountPortal(win, { env: "game" });
    await flush();
    click(root, '.dp-row [data-action="register"]');
    await flush();

    const tap = async (index: number) => {
      pad.buttons[index].pressed = true;
      await new Promise((resolve) => setTimeout(resolve, 140));
      pad.buttons[index].pressed = false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    };

    await tap(13); // D-pad down
    const focused = root.querySelector(".dp-car.is-pad-focus") as unknown as HTMLElement;
    expect(focused).not.toBeNull();
    expect(focused.getAttribute("data-id")).toBe("car-2");

    await tap(0); // A
    const picked = root.querySelector('[data-action="pick-car"][data-id="car-2"]') as unknown as HTMLElement;
    expect(picked.className).toContain("is-selected");
    expect(root.querySelector(".dp-car.is-pad-focus")).not.toBeNull();
  });

  test("results: history, classification, standings and the next page", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    const first = {
      id: "27217:301166:42",
      position: 1,
      positionText: "1st",
      date: "2026-11-20T12:00:00.000Z",
      round: "Week 52 · Race 15",
      series: "GT4 Super Sprint",
      eventId: "27217",
      raceId: "301166",
      classId: "42",
      resultsPath: "/events/27217/results?filter_class_id=42",
    };
    const second = { ...first, id: "27218:301200:43", position: 2, positionText: "2nd", series: "GT3 Sprint" };
    const classificationPath = "/api/results/race?event=27217&race=301166&class=42";
    const standingsPath = "/api/results/standings?event=27217&class=42";
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
        "/api/update": { success: true, data: null },
        "/api/results?page=1": { success: true, data: { results: [first], page: 1, nextPage: 2 } },
        "/api/results?page=2": { success: true, data: { results: [second], page: 2, nextPage: null } },
        [classificationPath]: {
          success: true,
          data: {
            eventId: "27217",
            raceId: "301166",
            classId: "42",
            series: "GT4 Super Sprint",
            track: "Imola",
            carClass: "GT4",
            rows: [
              {
                position: 1,
                positionText: "1st",
                driver: "Speedy",
                vehicle: "Porsche 718 Cayman GT4",
                laps: 14,
                bestLap: "1:44.210",
                raceTime: "24:31.002",
                points: 25,
              },
              {
                position: 2,
                positionText: "2nd",
                driver: "Rival",
                vehicle: "BMW M4 GT4",
                laps: 14,
                bestLap: "1:44.900",
                raceTime: "24:33.100",
                points: 18,
              },
            ],
          },
        },
        [standingsPath]: {
          success: true,
          data: {
            eventId: "27217",
            classId: "42",
            series: "GT4 Super Sprint",
            rounds: ["R1", "R2"],
            rows: [
              { position: 1, driver: "Speedy", rounds: [], points: 120 },
              { position: 2, driver: "Rival", rounds: [], points: 98 },
            ],
            page: 1,
            nextPage: null,
          },
        },
      },
      calls,
    );
    const { root } = mountPortal(win);
    await flush();

    click(root, '[data-action="view"][data-value="results"]');
    await flush();

    expect(calls.some((call) => call.url === "/api/results?page=1")).toBe(true);
    const list = root.querySelector(".dp-list") as unknown as HTMLElement;
    expect(list.innerHTML).toContain("GT4 Super Sprint");
    expect(list.innerHTML).toContain("NOVEMBER 2026");
    expect((root.querySelector(".dp-hero") as unknown as HTMLElement).innerHTML).toContain("MY RESULTS");

    click(root, `[data-action="result"][data-id="${first.id}"]`);
    await flush();

    expect(calls.some((call) => call.url === classificationPath)).toBe(true);
    const side = root.querySelector(".dp-side") as unknown as HTMLElement;
    expect(side.innerHTML).toContain("CLASSIFICATION");
    expect(side.innerHTML).toContain("Speedy");
    expect(side.innerHTML).toContain("1:44.210");
    expect(side.querySelector(".dp-class-row.is-you")!.textContent).toContain("Speedy");

    click(root, '[data-action="result-standings"]');
    await flush();

    expect(calls.some((call) => call.url === standingsPath)).toBe(true);
    expect(side.innerHTML).toContain("SERIES STANDINGS");
    expect(side.innerHTML).toContain("120");
    expect(side.querySelector(".dp-class-row.is-you")!.textContent).toContain("Speedy");

    click(root, '[data-action="results-more"]');
    await flush();

    expect(calls.some((call) => call.url === "/api/results?page=2")).toBe(true);
    expect(list.innerHTML).toContain("GT3 Sprint");
    expect(list.innerHTML).not.toContain("LOAD MORE RESULTS");
  });

  test("results: signed out asks for sign-in and never fetches history", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: false } },
        "/api/update": { success: true, data: null },
      },
      calls,
    );
    const { root } = mountPortal(win);
    await flush();

    click(root, '[data-action="view"][data-value="results"]');
    await flush();

    expect((root.querySelector(".dp-list") as unknown as HTMLElement).innerHTML).toContain(
      "SIGN IN TO SEE YOUR RESULTS",
    );
    expect(calls.some((call) => call.url.startsWith("/api/results"))).toBe(false);
  });

  test("results: a failed classification offers a retry", async () => {
    const win = makeWindow();
    const calls: FetchCall[] = [];
    const result = {
      id: "27217:301166:42",
      position: 1,
      positionText: "1st",
      date: "2026-11-20T12:00:00.000Z",
      round: "Week 52 · Race 15",
      series: "GT4 Super Sprint",
      eventId: "27217",
      raceId: "301166",
      classId: "42",
    };
    const classificationPath = "/api/results/race?event=27217&race=301166&class=42";
    evaluatePortal(
      win,
      {
        "/api/daily-races": { success: true, data: [], at: Date.now() },
        "/auth/status": { success: true, data: { authenticated: true, username: "speedy" } },
        "/api/update": { success: true, data: null },
        "/api/results?page=1": { success: true, data: { results: [result], page: 1, nextPage: null } },
        [classificationPath]: { success: false, error: "acevo.gg did not answer" },
      },
      calls,
    );
    const { root } = mountPortal(win);
    await flush();

    click(root, '[data-action="view"][data-value="results"]');
    await flush();
    click(root, `[data-action="result"][data-id="${result.id}"]`);
    await flush();

    const side = root.querySelector(".dp-side") as unknown as HTMLElement;
    expect(side.innerHTML).toContain("acevo.gg did not answer");
    click(root, `[data-action="result-retry"][data-id="${result.id}"]`);
    await flush();

    expect(calls.filter((call) => call.url === classificationPath).length).toBe(2);
  });

  test("offline shows the companion hint and reconnecting replaces it with data", async () => {
    const win = makeWindow();
    let online = false;
    let status: ((state: string) => void) | null = null;
    const transport = {
      name: "http",
      request: () =>
        online
          ? Promise.resolve({ success: true, data: [makeRace()], at: Date.now() })
          : Promise.reject(new Error("Companion server is offline")),
      onStatus: (fn: (state: string) => void) => {
        status = fn;
        return () => {};
      },
    };
    evaluatePortal(win, {});
    const { root } = mountPortal(win, { transport });

    status!("offline");
    await flush();

    const banner = root.querySelector(".dp-banner") as unknown as HTMLElement;
    expect(banner.innerHTML).toContain("CAN'T REACH THE COMPANION");
    expect(banner.innerHTML).toContain("Start <b>ACE Daily Portal</b>");
    expect((root.querySelector("[data-ref=connText]") as unknown as HTMLElement).textContent).toBe("SERVER OFFLINE");

    online = true;
    status!("online");
    await flush();

    expect((root.querySelector(".dp-banner") as unknown as HTMLElement).innerHTML).not.toContain(
      "CAN'T REACH THE COMPANION",
    );
    expect((root.querySelector(".dp-list") as unknown as HTMLElement).innerHTML).toContain("GT4 Super Sprint");
    expect((root.querySelector("[data-ref=connText]") as unknown as HTMLElement).textContent).toBe("ONLINE");
  });
});

describe("dailyportal.js with the loader API", () => {
  test("mounts the launcher, reads the bridge snapshot and toggles on the key", async () => {
    const win = makeWindow();
    const bridge = {
      server: "ace-daily-portal",
      written: Date.now(),
      snapshot: {
        auth: { authenticated: false },
        races: { success: true, data: [race] },
        notifications: { events: [{ id: "evt-1", kind: "starting", title: "Race soon", body: "10 minutes" }] },
      },
    };
    const adapter = evaluateAdapter(win, bridge, {
      toggleKey: "F7",
      corner: "top-right",
      launcherInCar: true,
      notifications: true,
      autoUpdate: true,
      quitWithGame: true,
    });

    const attach = adapter.attach()!;
    const root = win.document.createElement("div");
    const st = attach(root);
    await flush();

    // Launcher markup and the bound key hint.
    expect(root.innerHTML).toContain("DAILY PORTAL");
    expect(root.innerHTML).toContain("F7");
    expect((root.querySelector(".dpg-bar") as unknown as HTMLElement).className).toContain("dpg-top-right");
    expect(adapter.mountOptions().controller).toBe(true);

    // Snapshot reads come straight out of bridge.json.
    const res = await adapter.mountOptions().transport.request("GET", "/api/daily-races");
    expect(res.success).toBe(true);
    expect(res.data[0].id).toBe(race.id);

    // The bridge event reached the toast layer.
    expect(root.innerHTML).toContain("Race soon");

    // The key opens the overlay and tells the portal it is visible.
    adapter.keyHandler()!();
    expect((root.querySelector(".dpg-overlay") as unknown as HTMLElement).className).toContain("is-open");
    expect(adapter.visible()).toBe(true);

    // onNext drives the collapsed countdown.
    adapter.mountOptions().onNext({ start: Date.now() + 10 * 60_000 });
    expect((root.querySelector("[data-ref=next]") as unknown as HTMLElement).textContent).toContain("10 MIN");

    adapter.detach()!(st);
    expect(adapter.destroyed()).toBe(true);
  });

  test("hides the launcher in the HUD when the option is off", () => {
    const win = makeWindow();
    const bridge = { server: "ace-daily-portal", written: Date.now(), snapshot: {} };
    const adapter = evaluateAdapter(win, bridge, {
      toggleKey: "F8",
      corner: "bottom-left",
      launcherInCar: false,
      notifications: false,
      autoUpdate: true,
      quitWithGame: true,
    });
    (win as any).ACEUIAppLoader.page = "hud.html";

    const root = win.document.createElement("div");
    const st = adapter.attach()!(root);

    const bar = root.querySelector(".dpg-bar") as unknown as HTMLElement;
    expect(bar.className).toContain("dpg-bottom-left");
    expect(bar.className).toContain("is-hidden");
    expect(adapter.mountOptions().controller).toBe(false);
    adapter.detach()!(st);
  });
});

describe("top bar ratings", () => {
  const routes = (auth: Record<string, unknown>) => ({
    "/api/daily-races": { success: true, data: [makeRace()], at: Date.now() },
    "/auth/status": { success: true, data: auth },
    "/api/update": { success: true, data: null },
  });

  test("signed in, shows the grid rating with its rank and the safety rating", async () => {
    const win = makeWindow();
    evaluatePortal(win, routes({ authenticated: true, ratings: { grid: 3141, gridRank: "Gold", safety: 12.3 } }));
    const { root } = mountPortal(win);
    await flush();

    const ratings = root.querySelector(".dp-ratings") as unknown as HTMLElement;
    expect(ratings.className).toContain("is-shown");
    expect(ratings.textContent).toContain("GRID · GOLD");
    expect(ratings.textContent).toContain("3,141");
    expect(ratings.textContent).toContain("SR 12.30");
  });

  test("stays hidden when signed out or before the first ratings arrive", async () => {
    for (const auth of [{ authenticated: false }, { authenticated: true }]) {
      const win = makeWindow();
      evaluatePortal(win, routes(auth));
      const { root } = mountPortal(win);
      await flush();

      const ratings = root.querySelector(".dp-ratings") as unknown as HTMLElement;
      expect(ratings.className).not.toContain("is-shown");
      expect(ratings.textContent).toBe("");
    }
  });
});

describe("a booked race that has started", () => {
  test("keeps the hero and offers JOIN RACE once its server is known", async () => {
    const win = makeWindow();
    const live = makeRace({
      status: "registered",
      startTime: new Date(Date.now() - 5 * 60_000).toISOString(),
      raceServer: { name: "Fake Race Server", password: "fake", join: "join:192.0.2.1:9600|fake" },
    });
    evaluatePortal(win, {
      "/api/daily-races": { success: true, data: [live], at: Date.now() },
      "/auth/status": { success: true, data: { authenticated: true } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    const hero = root.querySelector(".dp-hero") as unknown as HTMLElement;
    expect(hero.textContent).toContain("YOUR RACE IS ON");
    expect(hero.querySelector('[data-action="join"][data-value="race"]')?.textContent).toBe("JOIN RACE");
  });
});

describe("session lengths", () => {
  const sessions = {
    practice: { value: 3, unit: "min" },
    qualifying: { value: 5, unit: "min" },
    race: { value: 3, unit: "laps" },
  };

  test("the race detail shows practice, qualifying and race, and the timeline the race", async () => {
    const win = makeWindow();
    evaluatePortal(win, {
      "/api/daily-races": {
        success: true,
        data: [
          makeRace({
            sessions,
            registrationOpens: new Date(Date.now() - 3_600_000).toISOString(),
            registrationCloses: new Date(Date.now() + 2 * 3_600_000 - 60_000).toISOString(),
          }),
        ],
        at: Date.now(),
      },
      "/auth/status": { success: true, data: { authenticated: false } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    const boxes = root.querySelector(".dp-facts--sessions") as unknown as HTMLElement;
    expect(boxes.textContent).toContain("3 MINPRACTICE");
    expect(boxes.textContent).toContain("5 MINQUALIFYING");
    expect(boxes.textContent).toContain("3 LAPSRACE");
    expect(root.querySelector(".dp-phase--race")?.textContent).toContain("RACE · 3 LAPS");
    expect(root.querySelector(".dp-detail")?.textContent).not.toContain("MINUTES");
  });

  test("without sessions the detail keeps the event's total minutes", async () => {
    const win = makeWindow();
    evaluatePortal(win, {
      "/api/daily-races": { success: true, data: [makeRace()], at: Date.now() },
      "/auth/status": { success: true, data: { authenticated: false } },
      "/api/update": { success: true, data: null },
    });
    const { root } = mountPortal(win);
    await flush();

    expect(root.querySelector(".dp-facts--sessions")).toBeNull();
    expect(root.querySelector(".dp-detail")?.textContent).toContain("MINUTES");
  });
});
