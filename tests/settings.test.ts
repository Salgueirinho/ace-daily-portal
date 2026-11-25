import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_SETTINGS,
  hasSettingsFile,
  loadSettings,
  parseSettingsPatch,
  saveSettings,
  settingsFile,
  updateSettings,
} from "../src/server/settings.ts";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dp-settings-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("settings", () => {
  test("defaults to automatic updates and closing with the game", () => {
    const dir = tempDir();
    expect(loadSettings(dir, {})).toEqual(DEFAULT_SETTINGS);
    expect(hasSettingsFile(dir)).toBe(false);
  });

  test("saves and reloads, and keeps the other key when one changes", () => {
    const dir = tempDir();
    saveSettings({ version: 1, autoUpdate: false, quitWithGame: true }, dir);
    expect(loadSettings(dir, {})).toEqual({ version: 1, autoUpdate: false, quitWithGame: true });
    expect(hasSettingsFile(dir)).toBe(true);

    const changed = updateSettings({ quitWithGame: false }, dir);
    expect(changed).toEqual({ version: 1, autoUpdate: false, quitWithGame: false });

    const file = settingsFile(dir);
    expect(JSON.parse(readFileSync(file, "utf-8")).autoUpdate).toBe(false);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("environment variables override the file without being saved", () => {
    const dir = tempDir();
    saveSettings({ version: 1, autoUpdate: true, quitWithGame: true }, dir);

    const env = { ACE_DAILY_PORTAL_AUTO_UPDATE: "off", ACE_DAILY_PORTAL_QUIT_WITH_GAME: "off" };
    expect(loadSettings(dir, env)).toEqual({ version: 1, autoUpdate: false, quitWithGame: false });

    updateSettings({ quitWithGame: true }, dir);
    expect(JSON.parse(readFileSync(settingsFile(dir), "utf-8"))).toEqual({
      version: 1,
      autoUpdate: true,
      quitWithGame: true,
    });
  });

  test("a corrupt file falls back to defaults and is rewritten on the next save", () => {
    const dir = tempDir();
    writeFileSync(settingsFile(dir), "{not json");
    expect(loadSettings(dir, {})).toEqual(DEFAULT_SETTINGS);
    saveSettings({ version: 1, autoUpdate: false, quitWithGame: true }, dir);
    expect(loadSettings(dir, {}).autoUpdate).toBe(false);
  });

  test("only booleans for the two known keys survive an HTTP body", () => {
    expect(parseSettingsPatch({ autoUpdate: false, quitWithGame: "yes", evil: true, __proto__: 1 })).toEqual({
      autoUpdate: false,
    });
    expect(parseSettingsPatch(null)).toEqual({});
    expect(parseSettingsPatch("nope")).toEqual({});
    expect(parseSettingsPatch({ quitWithGame: true })).toEqual({ quitWithGame: true });
  });
});
