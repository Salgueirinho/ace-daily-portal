/**
 * `bun run doctor` — one screen of facts for "why is the portal not working?".
 * Read-only: it never writes or signs in, and cookies are never printed. Without `--live` it
 * never calls acevo.gg either; `--live` makes two anonymous GETs to check the parser.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json";
import manifest from "../ui/ingame/app.json";
import { getAuthStatus } from "../server/auth.ts";
import { aceSavedGamesCandidates, aceSavedGamesDir } from "../server/discovery.ts";
import {
  appDir,
  appMarkerPath,
  detectGameBuild,
  loaderInstalled,
  otherPackages,
  readLoaderMeta,
} from "../server/install.ts";
import { IS_COMPILED } from "../server/paths.ts";
import { startupStatus } from "../server/startup.ts";
import { SELF } from "../server/config.ts";
import { loadSettings, settingsFile } from "../server/settings.ts";
import { autoUpdateSupported, readStaged } from "../server/update-apply.ts";
import { aceGameDir } from "../server/discovery.ts";
import { gameProbe } from "../server/presence.ts";
import { checkParserLive } from "../server/acevo.ts";

const ok = (label: string, detail = "") => console.log(`  ✓ ${label}${detail ? `  ${detail}` : ""}`);
const warn = (label: string, detail = "") => console.log(`  ! ${label}${detail ? `  ${detail}` : ""}`);
const bad = (label: string, detail = "") => console.log(`  ✗ ${label}${detail ? `  ${detail}` : ""}`);

function tail(file: string, bytes = 256 * 1024): string {
  const size = statSync(file).size;
  const length = Math.min(bytes, size);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf-8");
}

function newestLog(aceDir: string): string | null {
  const logs = join(aceDir, "Logs");
  if (!existsSync(logs)) return null;
  const files = readdirSync(logs)
    .filter((file) => /^log-.*\.txt$/.test(file))
    .map((file) => ({ file, at: statSync(join(logs, file)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  return files[0] ? join(logs, files[0].file) : null;
}

export async function runDoctor(options: { live?: boolean } = {}): Promise<void> {
  console.log("");
  console.log(`ACE Daily Portal doctor (${IS_COMPILED ? "packaged" : "source"}${options.live ? ", live parser check" : ""})`);
  console.log("");

  console.log("Runtime");
  ok("Bun", Bun.version);
  ok("Platform", `${process.platform} ${process.arch}`);
  if (manifest.version === pkg.version) {
    ok("Version", `${pkg.version}`);
  } else {
    warn("Version mismatch", `package.json ${pkg.version}, app.json ${manifest.version}`);
  }
  console.log("");

  const ace = aceSavedGamesDir();
  console.log("Save folder");
  if (existsSync(ace)) {
    ok("Found", ace);
  } else {
    bad("Not found", ace);
    for (const candidate of aceSavedGamesCandidates().slice(0, 4)) {
      console.log(`      candidate: ${candidate}`);
    }
    console.log("      Start AC EVO once, or set ACE_SAVED_GAMES_DIR.");
  }
  console.log("");

  if (existsSync(ace)) {
    console.log("Install");
    const dir = appDir(ace);
    if (existsSync(dir)) ok("In-game app", dir);
    else bad("In-game app missing", dir);

    const marker = appMarkerPath(ace);
    if (existsSync(marker)) ok("Video marker", `${statSync(marker).size} bytes`);
    else bad("Video marker missing", marker);

    if (loaderInstalled(ace)) {
      const meta = readLoaderMeta();
      if (meta) {
        ok(
          "ACE UI App Loader",
          `${meta.tag} for ${meta.gameBuild} (${meta.verified === "sha256" ? "checksum verified" : "size checked"}, installed ${meta.installedAt.slice(0, 10)})`
        );
      } else {
        ok("ACE UI App Loader", "installed (version unknown; run the companion installer to record it)");
      }
    } else {
      warn("ACE UI App Loader", "not installed (mods\\ACEUIAppLoader.kspkg missing)");
    }

    const others = otherPackages(ace);
    if (others.length) warn("Other .kspkg mods", others.join(", "));
    console.log("");

    const build = detectGameBuild(ace);
    if (build) ok("Game build", build);
    else warn("Game build", "not found in Saved Games\\ACE\\Logs");
    console.log("");

    console.log("Bridge");
    const bridgeFile = join(dir, "bridge.json");
    try {
      const bridge = JSON.parse(readFileSync(bridgeFile, "utf-8")) as {
        written?: number;
        seq?: number;
        snapshot?: unknown;
      };
      const age = typeof bridge.written === "number" ? Date.now() - bridge.written : Infinity;
      if (age < 12_000) ok("bridge.json", `fresh (${(age / 1000).toFixed(1)}s, seq ${bridge.seq ?? "?"})`);
      else warn("bridge.json", `stale (${(age / 1000).toFixed(0)}s old)`);
      if (!bridge.snapshot) warn("Snapshot", "empty");
    } catch {
      warn("bridge.json", "missing (the companion server is not running or the app is not installed)");
    }
    console.log("");

    console.log("Logs");
    const log = newestLog(ace);
    if (!log) {
      warn("No game log", join(ace, "Logs"));
    } else {
      const lines = tail(log)
        .split(/\r?\n/)
        .filter((line) => line.includes("[DailyPortal]"))
        .slice(-5);
      if (lines.length) {
        for (const line of lines) console.log(`      ${line.trim()}`);
      } else {
        warn("No [DailyPortal] lines", log);
      }
    }
    console.log("");
  }

  console.log("Auth");
  const auth = getAuthStatus();
  if (auth.authenticated) {
    ok("Signed in", [auth.username, auth.verifiedAt && `verified ${auth.verifiedAt}`].filter(Boolean).join("  "));
  } else if (auth.expired) {
    warn("Sign-in expired", "sign in again from the portal");
  } else {
    warn("Not signed in", "public races work; registering needs a sign-in");
  }
  console.log("");

  console.log("Companion server");
  try {
    const response = await fetch(`${SELF}/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json()) as { success?: boolean; data?: { service?: string } };
    if (body.data?.service === "ace-daily-portal") ok("Running", SELF);
    else warn("Answered oddly", `${SELF}/health`);
  } catch {
    warn("Not running", SELF);
  }
  console.log("");

  console.log("Parser (live)");
  if (!options.live) {
    console.log("      Skipped; run 'bun run doctor --live' to fetch the public pages (two anonymous GETs).");
  } else {
    const health = await checkParserLive();
    if (!health.ok) {
      if (health.stale) {
        bad("acevo.gg changed", health.error || "the selectors no longer match");
        console.log("      Copy diagnostics from the portal footer and open an issue.");
      } else {
        bad("Could not check", health.error || "acevo.gg did not answer");
      }
    } else if (health.events === 0) {
      ok("Daily races", "the page parsed, but no events are published today");
    } else {
      ok(
        "Daily races",
        `${health.events} events` +
          (health.races ? `, ${health.races} upcoming rows in event ${health.eventId}` : "")
      );
      if (health.warning) warn("Event page", health.warning);
    }
  }
  console.log("");

  const startup = startupStatus();
  if (startup.supported) {
    if (startup.enabled) ok("Launch at login", startup.path || "");
    else console.log(`      Launch at login off (bun run cli startup on adds it)`);
  } else {
    console.log(`      Launch at login not supported on ${process.platform}`);
  }
  console.log("");

  console.log("Companion settings");
  const settings = loadSettings();
  ok("Automatic updates", settings.autoUpdate ? (autoUpdateSupported() ? "on" : "on (only the packaged exe can install)") : "off");
  ok("Close with AC EVO", settings.quitWithGame ? "yes" : "no");
  console.log(`      File: ${settingsFile()}`);
  const staged = readStaged();
  if (staged) ok("Update ready", `${staged.version} installs when the companion closes`);
  else console.log("      No update staged");
  const probe = gameProbe(process.platform, aceGameDir());
  if (!probe) console.log(`      Game process probe: not available on ${process.platform}`);
  console.log("");
}

if (import.meta.main) {
  await runDoctor({ live: process.argv.includes("--live") });
}
