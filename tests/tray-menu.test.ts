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
  progress: null,
  startWithGame: true,
};

function menu(state: Partial<MenuState> = {}) {
  const calls: unknown[] = [];
  const items = trayMenu(
    { ...STATE, ...state },
    {
      openPortal: () => calls.push("portal"),
      openLogs: () => calls.push("logs"),
      signOut: () => calls.push("sign out"),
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

  test("signing out is offered only while signed in", () => {
    const { calls, find } = menu();
    find("Sign out of acevo.gg")?.onClick?.();
    expect(calls).toEqual(["sign out"]);
    for (const auth of [{ authenticated: false }, { authenticated: false, expired: true }]) {
      expect(menu({ auth }).find("Sign out of acevo.gg")).toBeUndefined();
    }
  });

  test("a known update replaces the check with its install item", () => {
    const update = { current: "1.2.0", latest: "1.3.0", url: "https://example.test/release" };
    const { calls, find } = menu({ update });
    expect(find("Check for updates")).toBeUndefined();
    find("Install version 1.3.0")?.onClick?.();
    expect(calls).toEqual([update.url]);
  });
});

describe("the update in the menu", () => {
  const update = { current: "1.2.0", latest: "1.3.0", url: "https://example.test/release" };
  const about = (state: Partial<MenuState>) =>
    menu({ update, ...state })
      .items.filter((item) => /version|update/i.test(item.label))
      .map((item) => `${item.label}${item.disabled ? " (off)" : ""}`);

  test("shows how far the download is, and cannot be started twice", () => {
    expect(about({ progress: { state: "downloading", version: "1.3.0", percent: 42 } })).toEqual([
      "Downloading version 1.3.0… 42% (off)",
    ]);
  });

  test("says a restart is needed, and still finds later versions", () => {
    const progress = { state: "installed", version: "1.3.0" } as const;
    const done = "Version 1.3.0 installed: restart to use it (off)";
    expect(about({ progress })).toEqual([done, "Check for updates"]);
    expect(about({ progress, update: { ...update, latest: "1.4.0" } })).toEqual([done, "Install version 1.4.0"]);
  });

  test("says why it failed, and offers it again", () => {
    expect(about({ progress: { state: "failed", version: "1.3.0", reason: "the download stopped" } })).toEqual([
      "Update failed: the download stopped (off)",
      "Install version 1.3.0",
    ]);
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
