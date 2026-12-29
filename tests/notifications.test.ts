import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notificationCommand } from "../src/server/desktop-notify.ts";
import type { NotificationCenterOptions } from "../src/server/notifications.ts";
import { loadSeen, NotificationCenter, notificationsEnabled, saveSeen } from "../src/server/notifications.ts";
import type { DailyRace } from "../src/server/types.ts";

const NOW = Date.parse("2026-11-23T12:00:00Z");

function race(overrides: Partial<DailyRace> = {}): DailyRace {
  return {
    id: "acevo-27217-1",
    series: "GT4 Super Sprint",
    car: "",
    carClass: "GT4",
    track: "Imola",
    trackLayout: "GP",
    startTime: new Date(NOW + 60 * 60_000).toISOString(),
    registrationOpens: new Date(NOW - 60_000).toISOString(),
    registrationCloses: new Date(NOW + 59 * 60_000).toISOString(),
    durationMinutes: 28,
    splits: 0,
    registeredSplit: null,
    gridRatingMin: 0,
    gridRatingMax: 0,
    registeredCount: 0,
    maxEntries: 0,
    status: "open",
    thumbnail: "",
    raceServer: null,
    ...overrides,
  };
}

const server = { name: "Race server", password: "pw", join: "join:1.2.3.4:9000|pw" };

function center(overrides: Partial<NotificationCenterOptions> = {}) {
  let now = NOW;
  const events: string[] = [];
  const instance = new NotificationCenter({
    now: () => now,
    notify: (event) => void events.push(event.kind),
    ...overrides,
  });
  return {
    instance,
    events,
    advance: (ms: number) => void (now += ms),
    setNow: (value: number) => void (now = value),
  };
}

describe("NotificationCenter", () => {
  test("announces a registered race's server once", () => {
    const { instance, events } = center();
    const registered = race({ status: "registered", raceServer: server });

    instance.update([registered]);
    instance.update([registered]);

    expect(events).toEqual(["server-open"]);
  });

  test("warns ten minutes before a registered race, once", () => {
    const { instance, events, advance } = center();
    const soon = race({ status: "registered", startTime: new Date(NOW + 11 * 60_000).toISOString() });

    instance.update([soon]);
    expect(events).toEqual([]);

    advance(2 * 60_000); // 9 minutes left
    instance.update([soon]);
    instance.update([soon]);
    expect(events).toEqual(["starting"]);
  });

  test("announces registration opening on a scheduled -> open transition", () => {
    const { instance, events } = center();
    const upcoming = race({ status: "scheduled", startTime: new Date(NOW + 3 * 60 * 60_000).toISOString() });

    instance.update([upcoming]);
    expect(events).toEqual([]);

    instance.update([{ ...upcoming, status: "open", registrationOpens: new Date(NOW - 60_000).toISOString() }]);
    instance.update([{ ...upcoming, status: "open", registrationOpens: new Date(NOW - 60_000).toISOString() }]);

    expect(events).toEqual(["registration-open"]);
  });

  test("uses the portal's 24-hour clock", () => {
    const bodies: string[] = [];
    const { instance } = center({ notify: (event) => void bodies.push(event.body) });
    const start = new Date(NOW + 3 * 60 * 60_000);
    const upcoming = race({ status: "scheduled", startTime: start.toISOString() });
    instance.update([upcoming]);
    instance.update([{ ...upcoming, status: "open", registrationOpens: new Date(NOW - 60_000).toISOString() }]);
    const hour = String(start.getHours()).padStart(2, "0");
    expect(bodies).toEqual([`GT4 Super Sprint · Imola at ${hour}:${String(start.getMinutes()).padStart(2, "0")}.`]);
  });

  test("after a restart, only a freshly opened registration is announced", () => {
    const fresh = center();
    fresh.instance.update([race({ registrationOpens: new Date(NOW - 2 * 60_000).toISOString() })]);
    expect(fresh.events).toEqual(["registration-open"]);

    const old = center();
    old.instance.update([race({ registrationOpens: new Date(NOW - 2 * 60 * 60_000).toISOString() })]);
    expect(old.events).toEqual([]);
  });

  test("at most one registration opening per series", () => {
    const { instance, events } = center();
    const first = race({
      id: "first",
      status: "scheduled",
      startTime: new Date(NOW + 2 * 60 * 60_000).toISOString(),
    });
    const second = race({
      id: "second",
      status: "scheduled",
      startTime: new Date(NOW + 3 * 60 * 60_000).toISOString(),
    });
    instance.update([second, first]);

    const opened = { registrationOpens: new Date(NOW - 60_000).toISOString(), status: "open" as const };
    instance.update([
      { ...second, ...opened },
      { ...first, ...opened },
    ]);

    expect(events).toEqual(["registration-open"]);
    expect(instance.recentEvents().map((event) => event.raceId)).toEqual(["first"]);
  });

  test("does not announce registration for a race you are in", () => {
    const { instance, events } = center();
    instance.update([race({ status: "registered" })]);
    expect(events).toEqual([]);
  });

  test("keeps recent events for a short window", () => {
    const { instance, advance } = center();
    instance.update([race({ registrationOpens: new Date(NOW - 60_000).toISOString() })]);
    expect(instance.recentEvents().length).toBe(1);

    advance(3 * 60_000);
    expect(instance.recentEvents()).toEqual([]);
  });

  test("persists seen keys and respects them on restart", () => {
    let saved: Record<string, number> = {};
    const first = center({ persist: (seen) => void (saved = seen) });
    first.instance.update([race({ registrationOpens: new Date(NOW - 60_000).toISOString() })]);
    expect(Object.keys(saved)).toContain("registration-open:acevo-27217-1");

    const second = center({ initialSeen: saved });
    second.instance.update([race({ registrationOpens: new Date(NOW - 60_000).toISOString() })]);
    expect(second.events).toEqual([]);
  });
});

describe("seen persistence", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("round-trips a valid file", () => {
    const dir = mkdtempSync(join(tmpdir(), "ace-notifications-"));
    dirs.push(dir);
    const file = join(dir, "notifications.json");

    saveSeen({ "starting:race": NOW }, file);
    expect(loadSeen(file)).toEqual({ "starting:race": NOW });
  });

  test("ignores malformed files and values", () => {
    const dir = mkdtempSync(join(tmpdir(), "ace-notifications-"));
    dirs.push(dir);
    const file = join(dir, "notifications.json");

    writeFileSync(file, "not json");
    expect(loadSeen(file)).toEqual({});

    writeFileSync(file, JSON.stringify({ seen: { ok: NOW, bad: "soon", nope: null } }));
    expect(loadSeen(file)).toEqual({ ok: NOW });
  });
});

describe("desktop notifications", () => {
  test("Windows command is a hidden PowerShell toast", () => {
    const body = "Driver\u2019s Cup \u2019) ; 'x' $(y)";
    const command = notificationCommand("win32", "Registration open", body);
    expect(command?.[0]).toBe("powershell.exe");
    // The helper shares the companion's console: -WindowStyle Hidden would hide that window.
    expect(command).not.toContain("-WindowStyle");

    const encoded = command?.at(-1) ?? "";
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    expect(script).toContain("CreateToastNotifier");
    // Text from acevo.gg must never be part of the script, whatever quotes it uses.
    expect(script).not.toContain("Cup");
    expect(script).not.toContain("\u2019");
    expect(script).toContain(Buffer.from(body, "utf-8").toString("base64"));
  });

  test("Linux command; nothing on other platforms", () => {
    expect(notificationCommand("darwin", "Title", "Body")).toBeNull();
    expect(notificationCommand("linux", "Title", "Body")).toEqual([
      "notify-send",
      "-a",
      "ACE Daily Portal",
      "Title",
      "Body",
    ]);
  });

  test("unsupported platforms have no command", () => {
    expect(notificationCommand("freebsd", "Title", "Body")).toBeNull();
  });

  test("ACE_DAILY_PORTAL_NOTIFICATIONS=off disables them", () => {
    const previous = process.env.ACE_DAILY_PORTAL_NOTIFICATIONS;
    process.env.ACE_DAILY_PORTAL_NOTIFICATIONS = "off";
    try {
      expect(notificationsEnabled()).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.ACE_DAILY_PORTAL_NOTIFICATIONS;
      else process.env.ACE_DAILY_PORTAL_NOTIFICATIONS = previous;
    }
  });
});
