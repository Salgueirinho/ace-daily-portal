import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings, saveSettings } from "../src/server/settings.ts";
import { type MenuState, statusLine, trayMenu } from "../src/server/tray-menu.ts";

const STATE: MenuState = {
  version: "1.2.0",
  health: "ok",
  auth: { authenticated: true },
  update: null,
  startWithGame: true,
};

function menu(state: Partial<MenuState> = {}) {
  const calls: unknown[] = [];
  const items = trayMenu(
    { ...STATE, ...state },
    {
      openPortal: () => calls.push("portal"),
      openLogs: () => calls.push("logs"),
      checkForUpdates: () => calls.push("check"),
      download: (update) => calls.push(update.url),
      setStartWithGame: (on) => calls.push(on),
      close: () => calls.push("close"),
    },
  ).filter((item) => item !== "separator");
  return { calls, items, find: (label: string) => items.find((item) => item.label === label) };
}

describe("statusLine", () => {
  test("says how acevo.gg and the sign-in are doing", () => {
    const signedOut = { authenticated: false };
    expect(statusLine({ health: "unknown", auth: signedOut })).toBe("Connecting to acevo.gg…");
    expect(statusLine({ health: "unreachable", auth: { authenticated: true } })).toBe("Can't reach acevo.gg");
    expect(statusLine({ health: "ok", auth: { authenticated: true } })).toBe("Connected to acevo.gg, signed in");
    expect(statusLine({ health: "ok", auth: signedOut })).toBe("Connected to acevo.gg, signed out");
    expect(statusLine({ health: "ok", auth: { authenticated: false, expired: true } })).toBe(
      "Connected to acevo.gg, sign-in expired",
    );
  });
});

describe("trayMenu", () => {
  test("Start with game shows its state and flips it", () => {
    const on = menu();
    expect(on.find("Start with game")?.checked).toBe(true);
    on.find("Start with game")?.onClick?.();
    const off = menu({ startWithGame: false });
    expect(off.find("Start with game")?.checked).toBe(false);
    off.find("Start with game")?.onClick?.();
    expect([...on.calls, ...off.calls]).toEqual([false, true]);
  });

  test("a known update replaces the check with its install item", () => {
    const update = { current: "1.2.0", latest: "1.3.0", url: "https://example.test/release" };
    const { calls, find } = menu({ update });
    expect(find("Check for updates")).toBeUndefined();
    find("Install version 1.3.0")?.onClick?.();
    expect(calls).toEqual([update.url]);
  });
});

describe("settings", () => {
  const dir = mkdtempSync(join(tmpdir(), "dp-settings-"));
  const file = join(dir, "settings.json");
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("default to starting with the game, survive a damaged file, and are kept", () => {
    expect(loadSettings(file).startWithGame).toBe(true);
    writeFileSync(file, "{nope");
    expect(loadSettings(file).startWithGame).toBe(true);
    saveSettings({ startWithGame: false }, file);
    expect(loadSettings(file).startWithGame).toBe(false);
  });
});
