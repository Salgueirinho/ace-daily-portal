/**
 * `bun run doctor` — one screen of facts for "why is the portal not working?".
 * Read-only: it never writes, signs in, or calls acevo.gg. Cookies are never printed.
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
} from "../server/install.ts";
import { IS_COMPILED } from "../server/paths.ts";
import { startupStatus } from "../server/startup.ts";
import { SELF } from "../server/config.ts";
import { loadSettings, settingsFile } from "../server/settings.ts";
import { autoUpdateSupported, readStaged } from "../server/update-apply.ts";
import { aceGameDir } from "../server/discovery.ts";
import { gameProbe } from "../server/presence.ts";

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

export async function runDoctor(): Promise<void> {
  console.log("");
  console.log(`ACE Daily Portal doctor (${IS_COMPILED ? "packaged" : "source"})`);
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

    if (loaderInstalled(ace)) ok("ACE UI App Loader", "installed");
    else warn("ACE UI App Loader", "not installed (mods\\ACEUIAppLoader.kspkg missing)");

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
  await runDoctor();
}
