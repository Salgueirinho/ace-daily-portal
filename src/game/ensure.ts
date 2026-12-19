/**
 * Keeps DailyPortal.kspkg in step with the game before every launch.
 *
 * The package carries copies of two stock files, so it must be rebuilt whenever the game
 * updates; and which record wins depends on every other .kspkg in mods, so also when those
 * change. A fingerprint of all of that (plus our own files) is stored beside the session;
 * when it matches, nothing happens. A rebuild takes well under a second.
 *
 * If the package cannot be built, ours is removed: a stale copy of the game's own pages could
 * break its menus, and the stock game is always the safe fallback.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../server/paths.ts";
import { VERSION } from "../server/version.ts";
import { BOOT, buildPackage, installPackage, PACKAGE_NAME, UI_FILES, uninstallPackage } from "./package.ts";

const STATE_FILE = "game-package.json";

export interface EnsureResult {
  action: "current" | "built" | "removed" | "skipped";
  error?: string;
  at: string;
}

let last: EnsureResult | null = null;
/** The outcome of the last check in this process, for the panel. */
export function lastEnsure(): EnsureResult | null {
  return last;
}

export function fingerprint(gameDir: string, modsDir: string): string {
  const content = statSync(join(gameDir, "content.kspkg"));
  const mods = existsSync(modsDir)
    ? readdirSync(modsDir)
        .filter((f) => f.toLowerCase().endsWith(".kspkg") && f !== PACKAGE_NAME)
        .sort()
        .map((f) => {
          const s = statSync(join(modsDir, f));
          return `${f}:${s.size}:${Math.round(s.mtimeMs)}`;
        })
    : [];
  const ours = Bun.hash(BOOT + Object.values(UI_FILES).join("\0") + VERSION).toString(16);
  return JSON.stringify({ content: `${content.size}:${Math.round(content.mtimeMs)}`, mods, ours });
}

export function ensurePackage(
  gameDir: string | null,
  modsDir: string,
  options: { force?: boolean } = {},
): EnsureResult {
  const at = new Date().toISOString();
  const stateFile = join(dataDir(), STATE_FILE);
  if (!gameDir || !existsSync(join(gameDir, "content.kspkg"))) {
    last = { action: "skipped", error: "AC EVO's install folder was not found", at };
    return last;
  }
  try {
    const print = fingerprint(gameDir, modsDir);
    const stored = existsSync(stateFile) ? readFileSync(stateFile, "utf-8") : "";
    if (!options.force && stored === print && existsSync(join(modsDir, PACKAGE_NAME))) {
      last = { action: "current", at };
      return last;
    }
    const build = buildPackage(gameDir, modsDir);
    installPackage(modsDir, build.bytes);
    writeFileSync(stateFile, print);
    console.log(`[game] rebuilt ${PACKAGE_NAME} (${build.padding} padding records)`);
    last = { action: "built", at };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error(`[game] could not build ${PACKAGE_NAME}: ${error}; removing it`);
    try {
      uninstallPackage(modsDir);
    } catch {
      // the game keeps the file open while it runs; nothing more to do
    }
    last = { action: "removed", error, at };
  }
  return last;
}
