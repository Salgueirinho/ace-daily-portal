import { extname, join } from "node:path";
import { serve } from "bun";
import { checkSession } from "./acevo.ts";
import {
  copyJoinString,
  copyText,
  driverRatings,
  getDailyRace,
  getRaceClassification,
  getRegistrationForm,
  getSeriesStandings,
  invalidateRaceCache,
  listDailyRaces,
  listMyResults,
  registerForRace,
  warmRaceCache,
  withdrawFromRace,
} from "./api.ts";
import { WEB_FILES } from "./assets.ts";
import { clearSession, getAuthStatus, initiateLogin, onSessionChange, parseCookieInput, setCookies } from "./auth.ts";
import { startBridge } from "./bridge.ts";
import { HOST, PORT, SELF } from "./config.ts";
import { desktopNotify } from "./desktop-notify.ts";
import { buildDiagnostics } from "./diagnostics.ts";
import { aceGameDir } from "./discovery.ts";
import { handleMcpRequest } from "./mcp.ts";
import { loadSeen, NotificationCenter, notificationsEnabled, saveSeen } from "./notifications.ts";
import { openUrl } from "./open-url.ts";
import { gameProbe, type PresenceHandle, startPresence } from "./presence.ts";
import { loadSettings, parseSettingsPatch, updateSettings } from "./settings.ts";
import { handleSetup } from "./setup.ts";
import { cancelSteamLogin, onSteamLoginChange, startSteamLogin, steamLoginState } from "./steam-login.ts";
import type { ApiResponse } from "./types.ts";
import { autoUpdateSupported, installOnQuit, pendingUpdate } from "./update-apply.ts";
import { checkForUpdate, currentVersion, RELEASES_URL } from "./update-check.ts";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

/**
 * Only the portal's own pages may call this server from a browser. Anything that changes
 * state (sign-in, register, withdraw) from another origin is refused, so a random website
 * open in the player's browser cannot act on their acevo.gg account through it. Requests
 * without an Origin (the CLI, MCP clients, the in-game bridge) are local and allowed.
 */
const ALLOWED_ORIGINS = new Set([SELF, `http://localhost:${PORT}`]);

function withCors(headers: Headers, request: Request): Headers {
  const origin = request.headers.get("origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    headers.set("Vary", "Origin");
  }
  return headers;
}

function originAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || ALLOWED_ORIGINS.has(origin);
}

function json<T>(data: ApiResponse<T>, status = 200, request: Request): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: withCors(new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" }), request),
  });
}

function notFound(request: Request): Response {
  return json({ success: false, error: "Not found" }, 404, request);
}

async function serveStaticFile(path: string, request: Request): Promise<Response | null> {
  const aliases: Record<string, string> = {
    "/": "/index.html",
    "/login": "/login.html",
    "/setup": "/setup.html",
    "/ingame": "/ingame/preview.html",
    "/ingame/": "/ingame/preview.html",
  };
  const filePath = WEB_FILES[aliases[path] || path];
  if (!filePath) return null; // only the files listed in assets.ts are ever served

  const file = Bun.file(filePath);
  const contentType = MIME_TYPES[extname(aliases[path] || path)] || "application/octet-stream";
  const headers = withCors(new Headers({ "Content-Type": contentType, "Cache-Control": "no-cache" }), request);
  return new Response(file, { headers });
}

/** Sign-in state plus the progress of a one-click Steam sign-in, if one is running. */
function authStatus() {
  const signIn = steamLoginState();
  const status = getAuthStatus();
  return {
    ...status,
    ratings: status.authenticated ? (driverRatings() ?? undefined) : undefined,
    signIn: signIn.state === "idle" ? undefined : signIn,
  };
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

async function route(path: string, method: string, request: Request): Promise<Response> {
  // The in-game bridge passes "/api/results?page=2" as one string; HTTP passes the full
  // URL. Both yield the same pathname and query here.
  const url = new URL(request.url);
  path = url.pathname;
  const query = url.searchParams;

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: withCors(new Headers(), request) });
  }

  if (method !== "GET" && !originAllowed(request)) {
    return json({ success: false, error: "Requests from other websites are not allowed" }, 403, request);
  }

  if (path === "/health" && method === "GET") {
    return json({ success: true, data: { status: "ok", service: "ace-daily-portal" } }, 200, request);
  }

  // "Is there a newer companion?" -- null when GitHub has no answer (offline, no releases).
  if (path === "/api/update" && method === "GET") {
    return json({ success: true, data: await updateStatus() }, 200, request);
  }

  // The two settings the player can change from the portal, the tray or the CLI.
  if (path === "/api/settings" && method === "GET") {
    return json({ success: true, data: loadSettings() }, 200, request);
  }

  if (path === "/api/settings" && method === "POST") {
    const patch = parseSettingsPatch(await readJson(request));
    if (!Object.keys(patch).length) {
      return json({ success: false, error: "No settings to change" }, 400, request);
    }
    const saved = updateSettings(patch);
    // "Close with the game" applies to the running companion too, not just the next start.
    if (patch.quitWithGame === true) {
      watchRequested = true;
      ensureGameWatch();
    } else if (patch.quitWithGame === false) {
      stopGameWatch();
    }
    return json({ success: true, data: saved }, 200, request);
  }

  // The Steam launch option starts the companion; if one is already running (launch at
  // login), tell it to leave when the game does instead of starting a second copy.
  if (path === "/api/watch" && method === "POST") {
    watchRequested = true;
    return json({ success: true, data: { watching: ensureGameWatch() } }, 200, request);
  }

  if (path === "/auth/status" && method === "GET") {
    return json({ success: true, data: authStatus() }, 200, request);
  }

  if (path === "/auth/steam-login/cancel" && method === "POST") {
    cancelSteamLogin();
    return json({ success: true, data: authStatus() }, 200, request);
  }

  // One-click sign-in: opens a throwaway browser window on acevo.gg's Steam login.
  if (path === "/auth/steam-login" && method === "POST") {
    const started = await startSteamLogin();
    return json(
      started.ok ? { success: true, data: authStatus() } : { success: false, error: started.error },
      200,
      request,
    );
  }

  if (path === "/auth/login" && method === "GET") {
    return json({ success: true, data: { ...initiateLogin(), page: `${SELF}/login` } }, 200, request);
  }

  // Opens the sign-in page on this PC's browser; used by the in-game CONNECT button.
  if (path === "/auth/open-browser" && method === "POST") {
    const opened = openUrl(`${SELF}/login`);
    return json(
      opened
        ? { success: true, data: { opened: true, url: `${SELF}/login` } }
        : { success: false, error: `Could not open a browser. Visit ${SELF}/login yourself.` },
      200,
      request,
    );
  }

  // Accepts raw cookies, a "Cookie:" line or a whole "Copy as cURL" command, and only keeps
  // them once acevo.gg confirms they are signed in.
  if (path === "/auth/cookies" && method === "POST") {
    const type = request.headers.get("content-type") || "";
    const raw = type.includes("application/json")
      ? String((await readJson(request)).cookies || "")
      : await request.text();
    const cookies = parseCookieInput(raw);
    if (!cookies) return json({ success: false, error: "Paste your acevo.gg cookies first." }, 400, request);

    const check = await checkSession(cookies);
    if (!check.signedIn) return json({ success: false, error: check.error || "Not signed in" }, 400, request);

    setCookies(cookies);
    invalidateRaceCache();
    warmRaceCache();
    return json({ success: true, data: { authenticated: true, eventCount: check.eventCount } }, 200, request);
  }

  if (path === "/auth/logout" && method === "POST") {
    clearSession();
    invalidateRaceCache();
    return json({ success: true, data: { authenticated: false } }, 200, request);
  }

  if (path === "/api/daily-races" && method === "GET") {
    return json(await listDailyRaces(), 200, request);
  }

  // Your finished races, a race's classification and its series standings. The history
  // needs a sign-in; the other two are public.
  if (path === "/api/results" && method === "GET") {
    return json(await listMyResults(Number(query.get("page") || "1")), 200, request);
  }

  if (path === "/api/results/race" && method === "GET") {
    return json(
      await getRaceClassification({
        eventId: query.get("event") || "",
        raceId: query.get("race") || "",
        classId: query.get("class") || "",
      }),
      200,
      request,
    );
  }

  if (path === "/api/results/standings" && method === "GET") {
    return json(
      await getSeriesStandings({
        eventId: query.get("event") || "",
        classId: query.get("class") || "",
        page: Number(query.get("page") || "1"),
      }),
      200,
      request,
    );
  }

  const raceMatch = path.match(/^\/api\/daily-races\/([^/]+)$/);
  if (raceMatch && method === "GET") {
    return json(await getDailyRace(decodeURIComponent(raceMatch[1])), 200, request);
  }

  const registerFormMatch = path.match(/^\/api\/daily-races\/([^/]+)\/register-form$/);
  if (registerFormMatch && method === "GET") {
    return json(await getRegistrationForm(decodeURIComponent(registerFormMatch[1])), 200, request);
  }

  const registerMatch = path.match(/^\/api\/daily-races\/([^/]+)\/register$/);
  if (registerMatch && method === "POST") {
    const body = await readJson(request);
    const carId = typeof body.carId === "string" ? body.carId : undefined;
    return json(await registerForRace(decodeURIComponent(registerMatch[1]), carId), 200, request);
  }

  const withdrawMatch = path.match(/^\/api\/daily-races\/([^/]+)\/withdraw$/);
  if (withdrawMatch && method === "POST") {
    return json(await withdrawFromRace(decodeURIComponent(withdrawMatch[1])), 200, request);
  }

  // A server's join string onto the Windows clipboard, for the Paste button in AC EVO's
  // server list (the game page has no clipboard of its own).
  if (path === "/api/clipboard" && method === "POST") {
    return json(await copyJoinString((await readJson(request)).text), 200, request);
  }

  // A sanitized support report. Written under the companion's data folder; never uploaded.
  // The in-game page has no clipboard, so it can ask the companion to copy the report.
  if (path === "/api/diagnostics" && method === "POST") {
    const bundle = await buildDiagnostics();
    return json({ success: true, data: { file: bundle.file, text: bundle.text } }, 200, request);
  }
  if (path === "/api/diagnostics/copy" && method === "POST") {
    const bundle = await buildDiagnostics();
    const copied = await copyText(bundle.text);
    return json(
      { success: true, data: { file: bundle.file, copied: copied.success, error: copied.error } },
      200,
      request,
    );
  }

  // Setup and settings for this PC (the /setup page). Same-page requests only; see setup.ts.
  if (path === "/api/setup" || path.startsWith("/api/setup/")) {
    const result = await handleSetup(path, method, request, {
      origins: ALLOWED_ORIGINS,
      body: method === "POST" ? await readJson(request) : {},
      appInstalled: ensureBridge,
      quit: () => setTimeout(() => shutdown({ relaunch: false }), 300),
    });
    if (result) return json(result.body, result.status, request);
  }

  return notFound(request);
}

/** Run one request through the HTTP router without a socket (used by the file bridge). */
async function dispatch(method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined && method !== "GET") {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const response = await route(path, method, new Request(`${SELF}${path}`, init));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const server = serve({
  hostname: HOST,
  port: PORT,
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/mcp") {
      return handleMcpRequest(request);
    }

    // Browser preview of the in-game app (/ingame/): it reads the real bridge.json and
    // posts its outbox here instead of into the game's storage.
    if (path === "/ingame/bridge.json" && bridge) {
      const file = Bun.file(join(bridge.appDir, "bridge.json"));
      if (await file.exists()) {
        return new Response(file, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
    }
    if (path === "/dev/outbox" && request.method === "POST" && bridge && originAllowed(request)) {
      const body = await readJson(request);
      bridge.inject(Array.isArray(body.requests) ? (body.requests as Parameters<typeof bridge.inject>[0]) : []);
      return json({ success: true }, 200, request);
    }

    if (path.startsWith("/api/") || path.startsWith("/auth/") || path === "/health") {
      return await route(path, request.method, request);
    }

    const staticResponse = await serveStaticFile(path, request);
    if (staticResponse) return staticResponse;

    return notFound(request);
  },
});

const notifications = new NotificationCenter({
  initialSeen: loadSeen(),
  persist: saveSeen,
  notify: (event) => {
    console.log(`[notify] ${event.title} — ${event.body}`);
    desktopNotify(event.title, event.body);
  },
});

const createBridge = () =>
  startBridge({
    handler: dispatch,
    snapshot: async () => {
      // A longer freshness window here: the heartbeat alone refreshes acevo.gg at most every 2 min.
      // The race list goes first: the fetch that refreshes it also reads the driver ratings.
      const races = await listDailyRaces({ freshMs: 2 * 60_000 });
      return {
        auth: authStatus(),
        races,
        notifications: { events: notifications.recentEvents() },
      };
    },
  });

let bridge = createBridge();

/** The in-game app may be installed from the setup page after this process started. */
function ensureBridge(): void {
  bridge ??= createBridge();
}

warmRaceCache();

// Desktop notifications must work even when the in-game app is not installed, so this
// loop does not depend on the bridge. The race cache makes it nearly free.
let notificationsBusy = false;
const refreshNotifications = async () => {
  if (notificationsBusy) return;
  notificationsBusy = true;
  try {
    const result = await listDailyRaces({ freshMs: 2 * 60_000 });
    if (result.data) notifications.update(result.data);
  } finally {
    notificationsBusy = false;
  }
};
const notificationTimer = setInterval(() => void refreshNotifications(), 15_000);
void refreshNotifications();
// A sign-in from the browser reaches the game on the next bridge write, not the next heartbeat.
onSessionChange(() => bridge?.poke());
onSteamLoginChange((state) => {
  if (state.state === "done") {
    invalidateRaceCache();
    warmRaceCache();
  }
  bridge?.poke();
});

// ------------------------------------------------------------------ settings, updates

/** The update check plus whether a verified exe is already waiting for the next quit. */
async function updateStatus() {
  const info = await checkForUpdate();
  const staged = stagedVersionOrNull();
  if (!info) {
    return staged
      ? {
          current: currentVersion(),
          latest: staged,
          available: true,
          staged: true,
          url: RELEASES_URL,
          checkedAt: Date.now(),
        }
      : null;
  }
  return { ...info, staged: staged !== null && staged === info.latest };
}

function stagedVersionOrNull(): string | null {
  try {
    return pendingUpdate()?.version ?? null;
  } catch {
    return null;
  }
}

/** Set by POST /api/watch (the Steam launch option) and by --steam at startup. */
let watchRequested = process.argv.includes("--steam") || process.argv.includes("--quiet");

/** True when the companion is about to quit because the game did (no relaunch then). */
let stoppedByGame = false;

let gameWatch: PresenceHandle | null = null;

/**
 * Start watching for AC EVO's exit, once. False when the setting is off or this platform
 * has no reliable probe -- in both cases the companion simply keeps running.
 */
function ensureGameWatch(): boolean {
  if (gameWatch) return true;
  if (!watchRequested) return false;
  if (!loadSettings().quitWithGame) return false;
  gameWatch = startPresence({
    probe: gameProbe(process.platform, aceGameDir()),
    log: (message) => console.log(`[presence] ${message}`),
    onQuit: () => {
      stoppedByGame = true;
      shutdown();
    },
  });
  return gameWatch !== null;
}

function stopGameWatch(): void {
  gameWatch?.stop();
  gameWatch = null;
}

// Started by the Steam launch option; an already-running companion is told via /api/watch.
if (watchRequested) ensureGameWatch();

console.log(`ACE Daily Portal companion server running at ${SELF}`);
console.log(`  Portal:   ${SELF}/            Sign in: ${SELF}/login`);
console.log(`  Preview:  ${SELF}/ingame/     MCP:     ${SELF}/mcp`);
console.log(
  `  API:      /health  /auth/*  /api/daily-races[/:id[/register-form|/register|/withdraw]]  /api/results[/race|/standings]  /api/update  /api/settings  /api/watch  /api/clipboard  /api/diagnostics`,
);
console.log(`  In game:  ${bridge ? "file bridge on" : "file bridge off (app not installed)"}`);
console.log(
  `  Notify:   ${notificationsEnabled() ? "desktop notifications on" : "off (ACE_DAILY_PORTAL_NOTIFICATIONS=off)"}`,
);
const settings = loadSettings();
console.log(
  `  Updates:  ${settings.autoUpdate && autoUpdateSupported() ? "automatic" : "manual"}` +
    (stagedVersionOrNull() ? ` (${stagedVersionOrNull()} ready)` : ""),
);
if (watchRequested)
  console.log(`  Lifetime: closes when AC EVO closes (${gameWatch ? "watching" : "no process probe"})`);

let stopping = false;

/**
 * Stop timers and the listener; safe to call twice (Ctrl+C, terminal close, tests).
 * `relaunch: false` installs a waiting update without starting the companion again.
 */
export function shutdown(options: { relaunch?: boolean } = {}): void {
  if (stopping) return;
  stopping = true;
  stopGameWatch();
  clearInterval(notificationTimer);
  try {
    bridge?.stop();
  } catch {
    // already stopped
  }
  try {
    server.stop(true);
  } catch {
    // already stopped
  }
  // A verified update installs when this process is gone; after a game-triggered quit it
  // stays closed until the next Steam launch instead of popping back up.
  try {
    const staged = loadSettings().autoUpdate ? pendingUpdate() : null;
    if (staged && installOnQuit(staged, { relaunch: options.relaunch !== false && !stoppedByGame })) {
      console.log(`[update] ${staged.version} installs now that the companion is closing`);
    }
  } catch {
    // best effort: a failed swap must never block quitting
  }
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => shutdown());
// Closing the console window (or logging off): the usual way to quit on Windows. Without a
// handler the process is simply killed, so a waiting update would never install on close.
process.on("SIGHUP", () => shutdown({ relaunch: false }));

export { server };
