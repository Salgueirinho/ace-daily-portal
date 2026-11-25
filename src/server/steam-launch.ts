/**
 * The `steam-launch` command, shared by the source CLI and the packaged companion.
 *
 * Steam replaces %command% with the game's own command. On Windows the launch option starts
 * the companion minimized with cmd; on Linux it points at a small wrapper script, because
 * the companion has to start before Proton and keep running after the game window closes.
 */
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type LaunchContext,
  linuxLaunchOption,
  linuxWrapper,
  windowsLaunchOption,
  wrapperPath,
} from "./launch-options.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";

/** What the launch option should start: this binary, or Bun plus this checkout's main.ts. */
export function launchContext(): LaunchContext {
  const command = IS_COMPILED
    ? [process.execPath, "--steam"]
    : [process.execPath, join(import.meta.dir, "main.ts"), "--steam"];
  const port = Number(process.env.ACE_DAILY_PORTAL_PORT) || undefined;
  return { command, port, savedGamesDir: process.env.ACE_SAVED_GAMES_DIR || null };
}

/** Print (and optionally write) the Steam launch option for this PC. */
export function printSteamLaunch(write: boolean): void {
  const context = launchContext();
  if (process.platform === "win32") {
    console.log("Steam > right-click AC EVO > Properties > General > Launch Options:\n");
    console.log(windowsLaunchOption(context));
    console.log("\nSteam replaces %command% with the game's own launch command.");
    if (!IS_COMPILED) console.log("Start it from the same checkout you want to use.");
    return;
  }

  const file = wrapperPath(dataDir());
  if (write) {
    writeFileSync(file, linuxWrapper(context), { mode: 0o755 });
    try {
      chmodSync(file, 0o755);
    } catch {
      // the mode flag above already covers it where supported
    }
    console.log(`Wrote ${file}\n`);
  }
  console.log("Steam > right-click AC EVO > Properties > General > Launch Options:\n");
  console.log(linuxLaunchOption(file));
  if (!existsSync(file)) {
    const example = IS_COMPILED ? `${process.execPath} --steam-launch --write` : "bun run cli steam-launch --write";
    console.log(`\nRun "${example}" first to create the wrapper.`);
  }
}
