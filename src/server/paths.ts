import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** True inside the single-file DailyPortal.exe built with `bun build --compile`. */
export const IS_COMPILED = import.meta.dir.includes("~BUN") || import.meta.dir.startsWith("/$bunfs");

/**
 * Where the companion keeps its own files (the acevo.gg session, settings). From a source
 * checkout that is src/server/data; a packaged build cannot write inside itself, so it uses
 * the platform's per-user data folder. ACE_DAILY_PORTAL_DATA overrides both.
 */
export function dataDirPath(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  compiled = IS_COMPILED,
): string {
  if (env.ACE_DAILY_PORTAL_DATA) return env.ACE_DAILY_PORTAL_DATA;
  if (!compiled) return join(import.meta.dir, "data");

  if (platform === "win32") {
    const home = env.USERPROFILE || env.HOME || ".";
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "ACE Daily Portal");
  }
  if (platform === "darwin") {
    return join(env.HOME || ".", "Library", "Application Support", "ACE Daily Portal");
  }
  return join(env.XDG_DATA_HOME || join(env.HOME || ".", ".local", "share"), "ACE Daily Portal");
}

/** The data folder, created on demand. Use dataDirPath() for read-only callers (doctor). */
export function dataDir(): string {
  const dir = dataDirPath();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
