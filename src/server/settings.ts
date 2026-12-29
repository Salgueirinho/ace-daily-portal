/** What the player chose in the tray menu, kept in settings.json in the data folder. */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";

export interface Settings {
  /** Run the companion when Steam starts the game. */
  startWithGame: boolean;
}

const DEFAULTS: Settings = { startWithGame: true };
const settingsPath = () => join(dataDir(), "settings.json");

/** A missing or damaged file means the defaults. */
export function loadSettings(path = settingsPath()): Settings {
  try {
    const doc = JSON.parse(readFileSync(path, "utf-8")) as Partial<Settings> | null;
    return { startWithGame: typeof doc?.startWithGame === "boolean" ? doc.startWithGame : DEFAULTS.startWithGame };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: Settings, path = settingsPath()): void {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(settings, null, 2));
  renameSync(temporary, path);
}
