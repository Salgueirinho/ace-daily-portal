import { join } from "node:path";
import { serve } from "bun";
import { lastEnsure } from "../game/ensure.ts";
import { UI_FILES } from "../game/package.ts";
import previewHtml from "../ui/game/preview.html" with { type: "text" };
import { checkSession } from "./acevo.ts";
import {
  acevoHealth,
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
import { clearSession, getAuthStatus, onSessionChange, parseCookieInput, setCookies } from "./auth.ts";
import { aceSavedGamesDir, startBridge } from "./bridge.ts";
import { HOST, PORT, SELF } from "./config.ts";
import { desktopNotify } from "./desktop-notify.ts";
import { loadSeen, NotificationCenter, saveSeen } from "./notifications.ts";
import { dataDir, IS_COMPILED } from "./paths.ts";
import { hostAllowed, protect, readLimitedBody, sameSite } from "./request-guard.ts";
import { installUpdate } from "./self-update.ts";
import { loadSettings, saveSettings } from "./settings.ts";
import { cancelSteamLogin, onSteamLoginChange, startSteamLogin, steamLoginState } from "./steam-login.ts";
import { thumbCache } from "./thumbs.ts";
import { shellOpen, startTray } from "./tray.ts";
import { trayMenu, type UpdateProgress } from "./tray-menu.ts";
import type { ApiResponse } from "./types.ts";
import { checkForUpdate, checkForUpdateNow, DEV_VERSION, knownUpdate, type UpdateInfo, VERSION } from "./version.ts";

/**
 * Only our own pages may call this server from a browser. Anything from another origin or site
 * is refused (see sameSite), so a random website open in the player's browser cannot act on the
 * player's acevo.gg account or read their answers through it. Requests without either header
 * (scripts, the game) are local and allowed.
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

function tooLarge(request: Request): Response {
  return json({ success: false, error: "Request too large" }, 413, request);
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

/** Forget the acevo.gg session, and load the races again as anybody sees them. */
function signOut(): void {
  cancelSteamLogin(); // or a sign-in still open would undo this
  clearSession();
  invalidateRaceCache();
  warmRaceCache();
}

/** Parsed JSON body; null when the body is too large to be one of ours. */
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await readLimitedBody(request);
  if (text === null) return null;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const query = url.searchParams;

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: withCors(new Headers(), request) });
  }

  if (path === "/health" && method === "GET") {
    return json({ success: true, data: { status: "ok", service: "ace-daily-portal" } }, 200, request);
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

  // Accepts raw cookies, a "Cookie:" line or a whole "Copy as cURL" command, and only keeps
  // them once acevo.gg confirms they are signed in.
  if (path === "/auth/cookies" && method === "POST") {
    const type = request.headers.get("content-type") || "";
    let raw: string | null;
    if (type.includes("application/json")) {
      const body = await readJson(request);
      raw = body === null ? null : String(body.cookies || "");
    } else {
      raw = await readLimitedBody(request);
    }
    if (raw === null) return tooLarge(request);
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
    signOut();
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
    if (body === null) return tooLarge(request);
    const carId = typeof body.carId === "string" ? body.carId : undefined;
    return json(await registerForRace(decodeURIComponent(registerMatch[1]), carId), 200, request);
  }

  const withdrawMatch = path.match(/^\/api\/daily-races\/([^/]+)\/withdraw$/);
  if (withdrawMatch && method === "POST") {
    return json(await withdrawFromRace(decodeURIComponent(withdrawMatch[1])), 200, request);
  }

  return notFound(request);
}

/** The bridge's way into `route`: the game's requests carry no Origin, like the CLI's. */
async function dispatch(method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined && method !== "GET") {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const response = await route(new Request(`${SELF}${path}`, init));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/**
 * /dev/ serves the in-game panel in a browser with the same relative layout as the game
 * (dailyportal/portal.js, dailyportal-live/bridge.json) on a stand-in menu page. Without
 * the game's STORAGE the panel posts its outbox to /dev/outbox instead. "Open portal" in the
 * tray menu opens it with #open, which goes straight to the panel.
 *
 * The exe serves the files built into it; a source checkout reads them again on every load.
 */
const GAME_UI = join(import.meta.dir, "..", "ui", "game");
async function devPreview(request: Request, path: string): Promise<Response | null> {
  if (path === "/dev" || path === "/dev/") {
    return new Response(null, { status: 302, headers: { Location: `${SELF}/dev/menu.html` } });
  }
  if (path === "/dev/menu.html") {
    const page = IS_COMPILED ? previewHtml : Bun.file(join(GAME_UI, "preview.html"));
    return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  const asset = path.match(/^\/dev\/dailyportal\/(portal\.(?:js|css))$/);
  if (asset) {
    const file = Bun.file(join(GAME_UI, asset[1]));
    return new Response(IS_COMPILED ? UI_FILES[asset[1]] : file, {
      headers: { "Content-Type": file.type, "Cache-Control": "no-store" },
    });
  }
  if (path === "/dev/dailyportal-live/bridge.json" && bridge) {
    const file = Bun.file(join(bridge.appDir, "bridge.json"));
    if (await file.exists()) return new Response(file, { headers: { "Cache-Control": "no-store" } });
  }
  const thumb = path.match(/^\/dev\/dailyportal-live\/thumbs\/(\w+\.(?:jpg|png))$/);
  if (thumb && bridge) {
    const file = Bun.file(join(bridge.appDir, "thumbs", thumb[1]));
    if (await file.exists()) return new Response(file);
  }
  if (path === "/dev/outbox" && request.method === "POST" && bridge) {
    const body = await readJson(request);
    if (body === null) return tooLarge(request);
    bridge.inject(Array.isArray(body.requests) ? (body.requests as Parameters<typeof bridge.inject>[0]) : []);
    return json({ success: true }, 200, request);
  }
  return null;
}

const server = serve({
  hostname: HOST,
  port: PORT,
  async fetch(request) {
    if (!hostAllowed(request.headers.get("host"))) {
      return protect(json({ success: false, error: "Unknown host" }, 403, request));
    }
    if (!sameSite(request.headers)) {
      return protect(json({ success: false, error: "Requests from other websites are not allowed" }, 403, request));
    }
    const path = new URL(request.url).pathname;
    const page = path.startsWith("/dev") ? await devPreview(request, path) : null;
    return protect(page ?? (await route(request)));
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

// Saved where the game can read them; a new picture reaches the game with the next bridge write.
const thumbs = thumbCache(join(aceSavedGamesDir(), "mods", "uiresources", "dailyportal-live"), {
  onSaved: () => bridge?.poke(),
});

const bridge = startBridge({
  handler: dispatch,
  snapshot: async () => {
    // The race list goes first: the fetch that refreshes it also reads the driver ratings.
    const races = await listDailyRaces({ freshMs: 2 * 60_000 });
    return {
      auth: authStatus(),
      races,
      thumbs: thumbs.sync(races.data ?? []),
      notifications: { events: notifications.recentEvents() },
      companion: { version: VERSION, update: await updateToOffer(), package: lastEnsure() },
    };
  },
});

warmRaceCache();

// Transition-based desktop notifications; the race cache makes this loop nearly free.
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
const notificationsTimer = setInterval(() => void refreshNotifications(), 15_000);
void refreshNotifications();

// A sign-in reaches the game on the next bridge write, not the next heartbeat.
onSessionChange(() => bridge?.poke());
onSteamLoginChange((state) => {
  if (state.state === "done") {
    invalidateRaceCache();
    warmRaceCache();
  }
  bridge?.poke();
});

/** The one-click update, for the tray menu. */
let updateProgress: UpdateProgress | null = null;

/** A newer release, unless it is already installed and only waits for a restart. */
async function updateToOffer(): Promise<UpdateInfo | null> {
  const update = await checkForUpdate();
  return updateProgress?.state === "installed" && updateProgress.version === update?.latest ? null : update;
}

// One desktop notification per newer release; the panel keeps showing it.
let toldAbout = "";
const tellAboutUpdate = async () => {
  const update = await updateToOffer();
  if (update && update.latest !== toldAbout) {
    toldAbout = update.latest;
    desktopNotify(
      "ACE Daily Portal update",
      `Version ${update.latest} is available: install it from the icon by the clock.`,
    );
  }
};
const updateTimer = setInterval(() => void tellAboutUpdate(), 6 * 60 * 60_000);
void tellAboutUpdate();

/**
 * "Close" in the tray menu. Stops everything the companion does but leaves the process alone:
 * started by Steam, it has to stay until the game exits. On its own, nothing is left to keep
 * it running and it ends by itself.
 */
function stopCompanion(): void {
  console.log("The companion was closed");
  tray?.stop();
  clearInterval(notificationsTimer);
  clearInterval(updateTimer);
  cancelSteamLogin();
  bridge?.stop();
  void server.stop(true);
}

/** Tray actions have no console: a failure the player should know about becomes a notification. */
function trayFailed(title: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[tray] ${title}: ${message}`);
  tray?.notify(title, message);
}

/** "Check for updates" in the tray menu: always answers, unlike the quiet check above. */
async function checkUpdatesFromTray(): Promise<void> {
  if (VERSION === DEV_VERSION) {
    tray?.notify("Check for updates", "This is a development build, so there is no version to compare.");
    return;
  }
  const { checked, info, reason } = await checkForUpdateNow();
  if (!checked) {
    const why =
      reason === "rate-limited"
        ? "GitHub is limiting requests right now. Try again in a few minutes."
        : "Could not reach GitHub. Try again later.";
    tray?.notify("Check for updates", why);
  } else if (info && updateProgress?.state === "installed" && updateProgress.version === info.latest) {
    tray?.notify("Check for updates", `Version ${info.latest} is installed. Restart the companion to use it.`);
  } else if (info) {
    toldAbout = info.latest;
    tray?.notify("Update available", `Version ${info.latest} is out. Install it from this icon's menu.`);
  } else tray?.notify("Check for updates", `You have the latest version (${VERSION}).`);
}

/** "Install version X": fetch the release, check its checksum, and put it in place. */
async function installUpdateFromTray(update: UpdateInfo): Promise<void> {
  if (!IS_COMPILED) {
    if (!shellOpen(update.url)) tray?.notify("Update available", `Version ${update.latest} is on GitHub.`);
    return;
  }
  if (updateProgress?.state === "downloading") return;
  const version = update.latest;
  updateProgress = { state: "downloading", version, percent: 0 };
  console.log(`[update] downloading version ${version}`);
  tray?.notify(`Downloading version ${version}`, "This icon's menu shows how far it is.");
  try {
    const { deferred } = await installUpdate(update, join(dataDir(), "DailyPortal.exe"), fetch, (percent) => {
      updateProgress = { state: "downloading", version, percent };
    });
    updateProgress = { state: "installed", version };
    console.log(`[update] version ${version} installed`);
    bridge?.poke();
    tray?.notify(
      `Version ${update.latest} installed`,
      deferred
        ? "Close AC EVO and the companion, then open the game again to use it."
        : "The next time you open the companion it will be the new version.",
    );
  } catch (err) {
    updateProgress = { state: "failed", version, reason: err instanceof Error ? err.message : String(err) };
    trayFailed("Could not install the update", err);
  }
}

const tray = startTray({
  tooltip: `ACE Daily Portal ${VERSION}`,
  onClose: stopCompanion,
  menu: () =>
    trayMenu(
      {
        version: VERSION,
        health: acevoHealth(),
        auth: getAuthStatus(),
        update: knownUpdate(),
        progress: updateProgress,
        startWithGame: loadSettings().startWithGame,
      },
      {
        openPortal: () => {
          if (!shellOpen(`${SELF}/dev/menu.html#open`))
            tray?.notify("Could not open the portal", "Open it from a browser instead.");
        },
        openLogs: () => {
          if (!shellOpen(dataDir())) trayFailed("Could not open the logs folder", new Error(dataDir()));
        },
        signOut: () => {
          try {
            signOut();
            tray?.notify("Signed out of acevo.gg", "To sign in again, open Daily Races.");
          } catch (err) {
            trayFailed("Could not sign out", err);
          }
        },
        checkForUpdates: () => void checkUpdatesFromTray(),
        download: (update) => void installUpdateFromTray(update),
        setStartWithGame: (on) => {
          try {
            saveSettings({ ...loadSettings(), startWithGame: on });
          } catch (err) {
            trayFailed("Could not save the setting", err);
            return;
          }
          if (!on) {
            tray?.notify(
              "The companion won't start with AC EVO",
              "To open it yourself, run DailyPortal.exe and pick Open companion.",
            );
          }
        },
        close: stopCompanion,
      },
    ),
});

console.log(`ACE Daily Portal ${VERSION} on ${SELF} (port ${server.port})`);
