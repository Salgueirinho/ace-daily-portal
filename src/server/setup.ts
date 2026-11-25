/**
 * The /setup page's API: what is installed on this PC, and the switches that change it.
 *
 * The packaged Windows companion has no console, so everything setup used to ask there lives
 * here. These routes install files and edit Steam's settings, so they only answer the page
 * itself: the Host must be our loopback address (no DNS rebinding) and every POST needs our own
 * Origin. The in-game bridge, the CLI and other local programs have neither.
 */
import { existsSync } from "node:fs";
import { PORT } from "./config.ts";
import { aceSavedGamesDir } from "./discovery.ts";
import {
  appDir,
  detectGameBuild,
  findLoaderRelease,
  installApp,
  installLoader,
  type LoaderRelease,
  loaderInstalled,
  otherPackages,
  readLoaderMeta,
} from "./install.ts";
import { ensureInstalledExe, installedExePath } from "./installed-exe.ts";
import { removeFromLaunchOptions } from "./launch-options.ts";
import { IS_COMPILED } from "./paths.ts";
import { hasSettingsFile, loadSettings, updateSettings } from "./settings.ts";
import { disableStartup, enableStartup, startupStatus } from "./startup.ts";
import { steamDir, steamRunningAsync } from "./steam-config.ts";
import {
  addSteamLaunch,
  declineSteamLaunch,
  launchContext,
  planSteamLaunch,
  readState,
  removeSteamLaunch,
} from "./steam-launch.ts";
import type { ApiResponse } from "./types.ts";
import { autoUpdateSupported } from "./update-apply.ts";
import { currentVersion } from "./update-check.ts";

export interface SetupContext {
  origins: Set<string>;
  body: Record<string, unknown>;
  /** Called after the in-game app was installed, so the bridge can start. */
  appInstalled: () => void;
  quit: () => void;
}

export interface SetupResult {
  status: number;
  body: ApiResponse<unknown>;
}

const ok = (data: unknown): SetupResult => ({ status: 200, body: { success: true, data } });
const refuse = (error: string, status = 200): SetupResult => ({ status, body: { success: false, error } });

/** Only our own page in a browser: loopback Host, and our Origin for anything that changes state. */
export function fromOwnPage(request: Request, origins: Set<string>, port = PORT): boolean {
  const host = request.headers.get("host");
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
  const origin = request.headers.get("origin");
  if (request.method === "GET") return !origin || origins.has(origin);
  return origin !== null && origins.has(origin);
}

// --------------------------------------------------------------------- status

/** The Steam line a "yes" would write: the exe's fixed place, or this checkout. */
function steamProgram(): string {
  return IS_COMPILED && process.platform === "win32" ? installedExePath() : process.execPath;
}

async function steamStatus() {
  if (process.platform !== "win32") return { state: "unsupported" as const };
  const dir = steamDir();
  const plan = planSteamLaunch(launchContext(steamProgram()), dir);
  if (plan.kind === "no-steam") return { state: "none" as const };
  const running = dir ? await steamRunningAsync(dir) : true;
  const base = {
    account: plan.account.name,
    current: plan.account.launchOptions,
    running,
    declined: Boolean(readState().declined),
    /** Steam already starts us, with a line from an earlier version or another place. */
    outdated: removeFromLaunchOptions(plan.account.launchOptions) !== null,
  };
  if (plan.kind === "manual") return { ...base, state: "manual" as const, reason: plan.reason, value: plan.line };
  if (plan.kind === "change") return { ...base, state: "change" as const, value: plan.value };
  return { ...base, state: "done" as const };
}

export async function setupStatus() {
  const ace = aceSavedGamesDir();
  const found = existsSync(ace);
  const startup = startupStatus();
  return {
    version: currentVersion(),
    packaged: IS_COMPILED,
    firstRun: !hasSettingsFile(),
    save: { found, path: ace },
    app: { installed: found && existsSync(appDir(ace)) },
    loader: {
      installed: found && loaderInstalled(ace),
      tag: readLoaderMeta()?.tag ?? null,
      gameBuild: found ? detectGameBuild(ace) : null,
    },
    otherMods: found ? otherPackages(ace) : [],
    settings: loadSettings(),
    autoUpdateSupported: autoUpdateSupported(),
    startup: { supported: startup.supported, enabled: startup.enabled },
    steam: await steamStatus(),
  };
}

/** Is there something a player should see after a double click? Never throws. */
export function needsSetup(): boolean {
  try {
    if (!hasSettingsFile()) return true;
    const ace = aceSavedGamesDir();
    if (!existsSync(ace) || !existsSync(appDir(ace)) || !loaderInstalled(ace)) return true;
    if (process.platform !== "win32" || readState().declined) return false;
    return planSteamLaunch(launchContext(steamProgram())).kind === "change";
  } catch {
    return false;
  }
}

// --------------------------------------------------------------------- loader

const LOADER_CACHE_MS = 10 * 60_000;
let loaderCache: { build: string; at: number; release: LoaderRelease | null } | null = null;

async function loaderRelease(): Promise<{ build: string | null; release: LoaderRelease | null }> {
  const build = detectGameBuild();
  if (!build) return { build: null, release: null };
  if (loaderCache && loaderCache.build === build && Date.now() - loaderCache.at < LOADER_CACHE_MS) {
    return { build, release: loaderCache.release };
  }
  const release = await findLoaderRelease(build);
  loaderCache = { build, at: Date.now(), release };
  return { build, release };
}

async function installLoaderNow(): Promise<SetupResult> {
  const { build, release } = await loaderRelease();
  if (!build) return refuse("Start AC EVO once, so its version is known, then try again.");
  if (!release) return refuse(`There is no ACE UI App Loader release for game ${build} yet.`);
  await installLoader(release);
  return ok({ tag: release.tag });
}

// --------------------------------------------------------------------- routes

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Null when the path is not one of these routes. */
export async function handleSetup(
  path: string,
  method: string,
  request: Request,
  context: SetupContext,
): Promise<SetupResult | null> {
  if (!fromOwnPage(request, context.origins)) return refuse("Only the portal's own setup page may do this", 403);
  try {
    if (path === "/api/setup" && method === "GET") return ok(await setupStatus());

    if (path === "/api/setup/loader" && method === "GET") {
      const { build, release } = await loaderRelease();
      return ok({ build, release: release && { tag: release.tag, asset: release.asset, size: release.size } });
    }
    if (method !== "POST") return null;

    if (path === "/api/setup/app") {
      const ace = aceSavedGamesDir();
      if (!existsSync(ace)) return refuse("Start AC EVO once: it creates the folder the portal is installed into.");
      const installed = await installApp(ace);
      context.appInstalled();
      return ok({ version: installed.version });
    }
    if (path === "/api/setup/loader") return await installLoaderNow();

    if (path === "/api/setup/settings") {
      const { autoUpdate, quitWithGame } = context.body;
      // Saving also marks the first run as done, even when nothing was changed.
      return ok(
        updateSettings({
          autoUpdate: typeof autoUpdate === "boolean" ? autoUpdate : undefined,
          quitWithGame: typeof quitWithGame === "boolean" ? quitWithGame : undefined,
        }),
      );
    }

    if (path === "/api/setup/startup") {
      if (typeof context.body.enabled !== "boolean") return refuse("Nothing to change", 400);
      if (context.body.enabled) ensureInstalledExe();
      const result = context.body.enabled ? enableStartup() : disableStartup();
      return result.ok ? ok({ enabled: context.body.enabled }) : refuse(result.error || "Windows refused the change");
    }

    if (path === "/api/setup/steam") {
      const action = context.body.action;
      if (action === "decline") {
        declineSteamLaunch();
        return ok({ declined: true });
      }
      if (action === "add") {
        const result = addSteamLaunch();
        return result.ok ? ok({ added: true }) : refuse(result.error || "Steam's settings could not be changed");
      }
      if (action === "remove") {
        const result = removeSteamLaunch();
        return result.errors.length ? refuse(result.errors[0]) : ok({ removed: result.changed });
      }
      return refuse("Nothing to change", 400);
    }

    if (path === "/api/setup/quit") {
      context.quit();
      return ok({ quitting: true });
    }
    return null;
  } catch (err) {
    return refuse(message(err));
  }
}
