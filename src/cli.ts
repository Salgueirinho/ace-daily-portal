import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAppLoaderPackage } from "./scripts/build-app-loader.ts";
import { checkSession, discoverRaceEndpoints } from "./server/acevo.ts";
import {
  getDailyRace,
  getRaceClassification,
  getSeriesStandings,
  listDailyRaces,
  listMyResults,
  registerForRace,
  withdrawFromRace,
} from "./server/api.ts";
import {
  clearSession,
  getAuthStatus,
  initiateLogin,
  loadSession,
  parseCookieInput,
  setCookies,
} from "./server/auth.ts";
import { SELF } from "./server/config.ts";
import { buildDiagnostics, ISSUES_URL } from "./server/diagnostics.ts";
import { aceSavedGamesDir, discoverAll } from "./server/discovery.ts";
import { appDir, appMarkerPath, installApp, loaderInstalled, uninstallApp } from "./server/install.ts";
import {
  type LaunchContext,
  linuxLaunchOption,
  linuxWrapper,
  windowsLaunchOption,
  wrapperPath,
} from "./server/launch-options.ts";
import { dataDir, IS_COMPILED } from "./server/paths.ts";
import { loadSettings, settingsFile, updateSettings } from "./server/settings.ts";
import { disableStartup, enableStartup, startupStatus } from "./server/startup.ts";
import { readStaged } from "./server/update-apply.ts";
import { checkForUpdate, RELEASES_URL } from "./server/update-check.ts";

const args = process.argv.slice(2);
const command = args[0];
const subcommand = args[1];

function printUsage() {
  console.log("ACE Daily Portal CLI");
  console.log("");
  console.log("Usage: bun run src/cli.ts <command> [args]");
  console.log("");
  console.log("Commands:");
  console.log("  server                      Start the companion server");
  console.log("  dev                         Start dev mode");
  console.log("  discover                    Find AC EVO paths on this PC");
  console.log("  install                     Install/update the in-game app");
  console.log("  uninstall --yes             Remove the in-game app (keeps the loader)");
  console.log("  doctor [--live]              Diagnose paths, install, bridge and auth");
  console.log("  startup [on|off]            Launch the companion when you log in");
  console.log("  update                      Check GitHub for a newer companion");
  console.log("  auto-update [on|off]        Install updates automatically (default on)");
  console.log("  steam-launch [--write]      Print the Steam launch-option line");
  console.log("  diagnostics [--print]       Save a sanitized support bundle");
  console.log("  build app-loader            Package the ACE UI App Loader app");
  console.log("  races list                  List upcoming daily races");
  console.log("  races get <id>              Get a specific race");
  console.log("  races discover <id>         Inspect register/withdraw endpoints");
  console.log("  races register <id>         Register for a race");
  console.log("  races withdraw <id>         Withdraw from a race");
  console.log("  results list [page]         Your finished races");
  console.log("  results race <event> <race> <class>  A race's classification");
  console.log("  results standings <event> <class> [page]  Season standings");
  console.log("  auth status                 Check acevo.gg auth status");
  console.log("  auth login                  Show login URL/instructions");
  console.log("  auth cookies <raw-string>   Paste browser Cookie header string");
  console.log("  auth logout                 Clear stored session");
  console.log("  mcp                         Print MCP endpoint info");
  console.log("");
  console.log("Environment:");
  console.log("  ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS=true  Allow agent register/withdraw");
}

/** What the Steam launch option should start: this exe, or Bun plus this checkout. */
function launchContext(): LaunchContext {
  const command = IS_COMPILED
    ? [process.execPath, "--steam"]
    : [process.execPath, join(import.meta.dir, "server", "main.ts"), "--steam"];
  const port = Number(process.env.ACE_DAILY_PORTAL_PORT) || undefined;
  return { command, port, savedGamesDir: process.env.ACE_SAVED_GAMES_DIR || null };
}

/** `bun run cli steam-launch`: print (and optionally write) the launch-option line. */
function printSteamLaunch(write: boolean): void {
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
    console.log(`\nRun "bun run cli steam-launch --write" first to create the wrapper.`);
  }
}

async function main() {
  if (!command) {
    printUsage();
    process.exit(0);
  }

  switch (command) {
    case "server":
      await import("./server/index.ts");
      break;

    case "dev":
      await import("./scripts/dev.ts");
      break;

    case "discover":
      console.log(JSON.stringify(discoverAll(), null, 2));
      break;

    case "install": {
      const ace = aceSavedGamesDir();
      if (!existsSync(ace)) {
        console.error(`AC EVO save folder not found: ${ace}\nStart the game once, or set ACE_SAVED_GAMES_DIR.`);
        process.exit(1);
      }
      const installed = await installApp(ace);
      console.log(JSON.stringify({ ...installed, loaderInstalled: loaderInstalled(ace) }, null, 2));
      if (!loaderInstalled(ace)) {
        console.error("ACE UI App Loader is not installed; the in-game app will not load until it is.");
      }
      break;
    }

    case "uninstall": {
      const ace = aceSavedGamesDir();
      if (!args.includes("--yes")) {
        console.log("This removes:");
        console.log(`  ${appDir(ace)}`);
        console.log(`  ${appMarkerPath(ace)}`);
        console.log("Run again with --yes to remove them. The ACE UI App Loader is kept.");
        break;
      }
      const result = uninstallApp(ace);
      console.log(JSON.stringify(result, null, 2));
      break;
    }

    case "doctor":
      await import("./scripts/doctor.ts").then((module) => module.runDoctor({ live: args.includes("--live") }));
      break;

    case "startup": {
      if (subcommand === "on" || subcommand === "off") {
        const result = subcommand === "on" ? enableStartup() : disableStartup();
        if (!result.ok) {
          console.error(result.error || "Could not change the startup entry.");
          process.exit(1);
        }
        console.log(
          `${subcommand === "on" ? "Launch at login enabled" : "Launch at login removed"}:\n  ${result.path}`,
        );
        break;
      }
      const status = startupStatus();
      if (!status.supported) {
        console.log(`Launch at login is not supported on ${process.platform}.`);
        break;
      }
      console.log(`Launch at login: ${status.enabled ? "enabled" : "off"}`);
      console.log(`  Entry: ${status.path}`);
      console.log(`  Runs:  ${[status.target.program, ...status.target.args].join(" ")}`);
      break;
    }

    case "update": {
      const info = await checkForUpdate({ force: true });
      if (!info) {
        console.log(`No update information (no published release, or GitHub is unreachable).`);
        console.log(RELEASES_URL);
        break;
      }
      if (info.available) {
        console.log(`Update available: ${info.latest} (you have ${info.current})`);
        console.log(info.url);
      } else {
        console.log(`Up to date (${info.current}).`);
      }
      break;
    }

    case "auto-update": {
      if (subcommand === "on" || subcommand === "off") {
        const saved = updateSettings({ autoUpdate: subcommand === "on" });
        console.log(`Automatic updates ${saved.autoUpdate ? "on" : "off"}.`);
        if (saved.autoUpdate && !IS_COMPILED) {
          console.log("A source checkout checks for updates but never replaces itself; the exe does.");
        }
        break;
      }
      const settings = loadSettings();
      console.log(`Automatic updates: ${settings.autoUpdate ? "on" : "off"}`);
      console.log(`Close with AC EVO: ${settings.quitWithGame ? "yes" : "no"}`);
      console.log(`  Settings: ${settingsFile()}`);
      const staged = readStaged();
      if (staged) console.log(`  Ready:    ${staged.version} installs when the companion closes`);
      break;
    }

    case "steam-launch":
      printSteamLaunch(args.includes("--write"));
      break;

    case "diagnostics": {
      const bundle = await buildDiagnostics();
      if (args.includes("--print")) {
        console.log(bundle.text);
      } else {
        console.log(`Saved ${bundle.file}`);
      }
      console.log(`Paste it into a new issue: ${ISSUES_URL}`);
      break;
    }

    case "build":
      if (subcommand === "app-loader") {
        const out = buildAppLoaderPackage();
        console.log(`Built app-loader package: ${out.outputDir}`);
        for (const warning of out.warnings) console.log(`  ! ${warning}`);
      } else {
        console.error("Unknown build target. Use 'app-loader'.");
        process.exit(1);
      }
      break;

    case "races": {
      if (subcommand === "list") {
        console.log(JSON.stringify(await listDailyRaces(), null, 2));
      } else if (subcommand === "get" && args[2]) {
        console.log(JSON.stringify(await getDailyRace(args[2]), null, 2));
      } else if (subcommand === "discover" && args[2]) {
        const match = args[2].match(/^acevo-(\d+)-(\d+)$/);
        if (!match) {
          console.error("ID must be in format acevo-<eventId>-<raceId>");
          process.exit(1);
        }
        const result = await discoverRaceEndpoints(loadSession(), match[1], match[2]);
        console.log(JSON.stringify(result, null, 2));
      } else if (subcommand === "register" && args[2]) {
        console.log(JSON.stringify(await registerForRace(args[2]), null, 2));
      } else if (subcommand === "withdraw" && args[2]) {
        console.log(JSON.stringify(await withdrawFromRace(args[2]), null, 2));
      } else {
        console.error("Unknown races command. Use list, get <id>, register <id>, or withdraw <id>.");
        process.exit(1);
      }
      break;
    }

    case "results": {
      if (subcommand === "list") {
        console.log(JSON.stringify(await listMyResults(Number(args[2] || "1")), null, 2));
      } else if (subcommand === "race" && args[2] && args[3] && args[4]) {
        console.log(
          JSON.stringify(await getRaceClassification({ eventId: args[2], raceId: args[3], classId: args[4] }), null, 2),
        );
      } else if (subcommand === "standings" && args[2] && args[3]) {
        console.log(
          JSON.stringify(
            await getSeriesStandings({ eventId: args[2], classId: args[3], page: Number(args[4] || "1") }),
            null,
            2,
          ),
        );
      } else {
        console.error(
          "Unknown results command. Use list [page], race <event> <race> <class>, or standings <event> <class> [page].",
        );
        process.exit(1);
      }
      break;
    }

    case "auth":
      if (subcommand === "status") {
        console.log(JSON.stringify(getAuthStatus(), null, 2));
      } else if (subcommand === "login") {
        console.log(JSON.stringify(initiateLogin(), null, 2));
      } else if (subcommand === "cookies" && args[2]) {
        const cookies = parseCookieInput(args[2]);
        const check = await checkSession(cookies);
        if (!check.signedIn) {
          console.error(JSON.stringify({ success: false, error: check.error }, null, 2));
          process.exit(1);
        }
        const session = setCookies(cookies);
        console.log(
          JSON.stringify(
            { success: true, authenticated: session.authenticated, eventCount: check.eventCount },
            null,
            2,
          ),
        );
      } else if (subcommand === "logout") {
        clearSession();
        console.log(JSON.stringify({ success: true, authenticated: false }, null, 2));
      } else {
        console.error("Unknown auth command. Use status, login, cookies, or logout.");
        process.exit(1);
      }
      break;

    case "mcp":
      console.log(`MCP endpoint: ${SELF}/mcp`);
      console.log("Transport: Streamable HTTP (GET for SSE, POST for messages, DELETE to close session)");
      console.log("");
      console.log("Tools:");
      console.log("  list_daily_races");
      console.log("  get_daily_race");
      console.log("  get_registration_form");
      console.log("  list_my_results");
      console.log("  get_race_classification");
      console.log("  get_series_standings");
      console.log("  register_for_race");
      console.log("  withdraw_from_race");
      console.log("  check_auth_status");
      console.log("  discover_ace_paths");
      console.log("  build_app_loader_package");
      console.log("");
      console.log("Resources:");
      console.log("  daily-races://upcoming");
      console.log("  auth://status");
      break;

    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
