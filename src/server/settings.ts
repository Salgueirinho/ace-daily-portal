/**
 * Companion settings the player can change without editing files:
 *
 *   autoUpdate    download newer releases and install them when the companion closes
 *   quitWithGame  close the companion when AC EVO does (Steam launch-option starts)
 *
 * They live next to session.json (see paths.ts), written atomically and 0600 where the
 * platform supports it. There is no secret in the file, but it shares the private folder.
 * `ACE_DAILY_PORTAL_AUTO_UPDATE` / `ACE_DAILY_PORTAL_QUIT_WITH_GAME` (on|off) override the
 * stored values for tests and portable installs; an override is never written back.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "./paths.ts";

export interface Settings {
  version: 1;
  autoUpdate: boolean;
  quitWithGame: boolean;
}

export type SettingsPatch = Partial<Pick<Settings, "autoUpdate" | "quitWithGame">>;

/** Updates and closing with the game are both on: the companion should stay out of the way. */
export const DEFAULT_SETTINGS: Settings = { version: 1, autoUpdate: true, quitWithGame: true };

export const SETTINGS_KEYS = ["autoUpdate", "quitWithGame"] as const;

type Env = Record<string, string | undefined>;

export function settingsFile(dir = dataDir()): string {
  return join(dir, "settings.json");
}

export function hasSettingsFile(dir = dataDir()): boolean {
  return existsSync(settingsFile(dir));
}

function envFlag(value: string | undefined): boolean | null {
  if (value === undefined) return null;
  const text = value.trim().toLowerCase();
  if (text === "on" || text === "1" || text === "true") return true;
  if (text === "off" || text === "0" || text === "false") return false;
  return null;
}

/** Only what is on disk (no env overrides, no defaults) -- used when saving. */
function readStored(dir?: string): Partial<Settings> {
  try {
    const raw = JSON.parse(readFileSync(settingsFile(dir), "utf-8")) as unknown;
    if (!raw || typeof raw !== "object") return {};
    const value = raw as Record<string, unknown>;
    const stored: Partial<Settings> = {};
    if (typeof value.autoUpdate === "boolean") stored.autoUpdate = value.autoUpdate;
    if (typeof value.quitWithGame === "boolean") stored.quitWithGame = value.quitWithGame;
    return stored;
  } catch {
    // missing or unreadable: defaults still work, the next save rewrites it
    return {};
  }
}

export function loadSettings(dir?: string, env: Env = process.env): Settings {
  const stored = readStored(dir);
  return {
    version: 1,
    autoUpdate: envFlag(env.ACE_DAILY_PORTAL_AUTO_UPDATE) ?? stored.autoUpdate ?? DEFAULT_SETTINGS.autoUpdate,
    quitWithGame: envFlag(env.ACE_DAILY_PORTAL_QUIT_WITH_GAME) ?? stored.quitWithGame ?? DEFAULT_SETTINGS.quitWithGame,
  };
}

export function saveSettings(settings: Settings, dir?: string): Settings {
  const next: Settings = {
    version: 1,
    autoUpdate: Boolean(settings.autoUpdate),
    quitWithGame: Boolean(settings.quitWithGame),
  };
  const file = settingsFile(dir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows has no POSIX mode; the per-user profile is the protection there
  }
  return next;
}

/** Merge a partial change into what is stored and return the saved result. */
export function updateSettings(patch: SettingsPatch, dir?: string): Settings {
  const stored = { ...DEFAULT_SETTINGS, ...readStored(dir) };
  return saveSettings(
    {
      version: 1,
      autoUpdate: patch.autoUpdate ?? stored.autoUpdate,
      quitWithGame: patch.quitWithGame ?? stored.quitWithGame,
    },
    dir,
  );
}

/** Accept only the two boolean keys from an HTTP body (unknown keys are ignored). */
export function parseSettingsPatch(value: unknown): SettingsPatch {
  const patch: SettingsPatch = {};
  if (!value || typeof value !== "object") return patch;
  const body = value as Record<string, unknown>;
  for (const key of SETTINGS_KEYS) {
    if (typeof body[key] === "boolean") patch[key] = body[key] as boolean;
  }
  return patch;
}
