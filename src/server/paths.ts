import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** True inside the single-file DailyPortal.exe built with `bun build --compile`. */
export const IS_COMPILED = import.meta.dir.includes("~BUN") || import.meta.dir.startsWith("/$bunfs");

/**
 * Where the companion keeps its own files (the acevo.gg session, settings). From a source
 * checkout that is src/server/data; the packaged app cannot write inside itself, so it uses
 * %LOCALAPPDATA%\ACE Daily Portal. ACE_DAILY_PORTAL_DATA overrides both.
 */
export function dataDirPath(): string {
  return (
    process.env.ACE_DAILY_PORTAL_DATA ||
    (IS_COMPILED
      ? join(process.env.LOCALAPPDATA || join(process.env.HOME || ".", ".local", "share"), "ACE Daily Portal")
      : join(import.meta.dir, "data"))
  );
}

/** The data folder, created on demand. Use dataDirPath() for read-only callers (doctor). */
export function dataDir(): string {
  const dir = dataDirPath();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
