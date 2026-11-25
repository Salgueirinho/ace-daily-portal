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

function makeWindow() {
  return new Window({ url: "http://127.0.0.1:41920/" });
}

interface FetchCall {
  url: string;
  method: string;
}

function evaluatePortal(win: Window, routes: Record<string, unknown>, calls: FetchCall[] = []) {
  const fetchStub = (url: string, init?: { method?: string }) => {
    const path = String(url).replace("http://portal.test", "");
    calls.push({ url: path, method: (init && init.method) || "GET" });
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
    PORTAL_JS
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
      calls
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
        error: "acevo.gg's daily races page no longer looks the way the portal expects (event links but no event cards).",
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
      root.innerHTML = "<div class=\"fake-portal\"></div>";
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

  const fn = new Function("window", "document", "localStorage", "XMLHttpRequest", "ACEUIAppLoader", "DailyPortal", ADAPTER_JS);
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
    adapter.detach()!(st);
  });
});
