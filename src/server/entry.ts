/**
 * Entry point of the packaged companion. Steam's wrapper mode is decided here, before anything
 * else loads: starting the game must not depend on the rest of the companion working.
 */
import { STEAM_RUN, steamRun } from "./steam-run.ts";

// argv: the exe (or bun), the embedded path (or this file), then the arguments.
if (process.platform === "win32" && process.argv.slice(2).includes(STEAM_RUN) && beforeCommand()) {
  const compiled = import.meta.dir.includes("~BUN");
  process.exit(await steamRun(compiled ? [] : [import.meta.path]));
}

await import("./main.ts");

/** Only our own switches may come before it; the game's arguments come after. */
function beforeCommand(): boolean {
  const args = process.argv.slice(2);
  return args.slice(0, args.indexOf(STEAM_RUN)).every((arg) => arg.startsWith("--env="));
}
