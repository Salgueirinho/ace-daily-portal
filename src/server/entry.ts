/**
 * DailyPortal.exe (and `bun run src/server/entry.ts`):
 *
 *   (no arguments)        install; if already installed, ask: open the companion, repair / update or uninstall
 *   companion             open the companion without asking (an older exe starts the installed one)
 *   setup                 install (or repair) without asking
 *   --steam-run <cmd>     Steam's wrapper mode: check the package, start the game, run the companion
 *   uninstall             undo the setup
 *   check                 read-only: can the package be built for this game?
 *   server                run the companion on its own (development)
 *   --version
 *
 * The packaged exe has no console window, so its output goes to companion.log in the data folder
 * (a command typed in a terminal attaches to it instead).
 */
import { join } from "node:path";
import { appendLog } from "./log-file.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { STEAM_RUN, steamRun } from "./steam-run.ts";
import { VERSION } from "./version.ts";
import { attachParentConsole } from "./windows-native.ts";

const args = process.argv.slice(2);
const steamMode = args.includes(STEAM_RUN);

function logToFile(): void {
  const file = join(dataDir(), "companion.log");
  const write =
    (level: string) =>
    (...parts: unknown[]) => {
      try {
        appendLog(file, `${new Date().toISOString()} ${level} ${parts.map(String).join(" ")}\n`);
      } catch {
        // nowhere to write: drop it
      }
    };
  console.log = write("info");
  console.error = write("error");
  console.warn = write("warn");
}

if (IS_COMPILED) {
  if (steamMode || args.length === 0 || args[0] === "companion") logToFile();
  else attachParentConsole();
}

const command = steamMode ? STEAM_RUN : (args[0] ?? "start");
if (command === STEAM_RUN) {
  console.log(`ACE Daily Portal ${VERSION}: started by Steam`);
  process.exit(await steamRun());
} else if (command === "--version" || command === "-v") {
  console.log(`ACE Daily Portal ${VERSION}`);
} else if (command === "start") {
  const { start } = await import("./setup.ts");
  const code = await start();
  if (code !== null) process.exit(code);
} else if (command === "companion") {
  const { openCompanion } = await import("./setup.ts");
  const code = await openCompanion();
  if (code !== null) process.exit(code);
} else if (command === "setup") {
  const { setup } = await import("./setup.ts");
  process.exit(await setup());
} else if (command === "uninstall") {
  const { uninstall } = await import("./setup.ts");
  process.exit(await uninstall());
} else if (command === "check") {
  // Read-only: can this PC's game be packaged? Builds in memory, installs nothing.
  const { buildPackage } = await import("../game/package.ts");
  const { aceGameDir, aceSavedGamesDir } = await import("./discovery.ts");
  const gameDir = aceGameDir();
  const modsDir = join(aceSavedGamesDir(), "mods");
  console.log(`ACE Daily Portal ${VERSION}\n  game: ${gameDir ?? "not found"}\n  mods: ${modsDir}`);
  if (!gameDir) process.exit(1);
  try {
    const build = buildPackage(gameDir, modsDir);
    console.log(`  package builds: ${(build.bytes.length / 1048576).toFixed(1)} MB, ${build.padding} padding records`);
    console.log(`  other mod packages: ${build.otherMods.length ? build.otherMods.join(", ") : "none"}`);
  } catch (err) {
    console.log(`  package does NOT build: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
} else if (command === "server") {
  await import("./index.ts");
} else {
  console.log("Usage: DailyPortal.exe [companion | setup | uninstall | check | server | --version]");
  process.exit(1);
}
