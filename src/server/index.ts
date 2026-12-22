import { join } from "node:path";
import { serve } from "bun";
import { lastEnsure } from "../game/ensure.ts";
import { checkSession } from "./acevo.ts";
import {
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
import { cancelSteamLogin, onSteamLoginChange, startSteamLogin, steamLoginState } from "./steam-login.ts";
import { thumbCache } from "./thumbs.ts";
import type { ApiResponse } from "./types.ts";
import { checkForUpdate, VERSION } from "./version.ts";

/**
 * Only our own pages may call this server from a browser. Anything that changes state
 * (sign-in, register, withdraw) from another origin is refused, so a random website open in
 * the player's browser cannot act on their acevo.gg account through it. Requests without an
 * Origin (scripts, the game) are local and allowed.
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

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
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
 * the game's STORAGE the panel posts its outbox to /dev/outbox instead.
 */
const GAME_UI = join(import.meta.dir, "..", "ui", "game");
async function devPreview(request: Request, path: string): Promise<Response | null> {
  if (path === "/dev" || path === "/dev/") return Response.redirect(`${SELF}/dev/menu.html`, 302);
  if (path === "/dev/menu.html") return new Response(Bun.file(join(GAME_UI, "preview.html")));
  const asset = path.match(/^\/dev\/dailyportal\/(portal\.(?:js|css))$/);
  if (asset) return new Response(Bun.file(join(GAME_UI, asset[1])), { headers: { "Cache-Control": "no-store" } });
  if (path === "/dev/dailyportal-live/bridge.json" && bridge) {
    const file = Bun.file(join(bridge.appDir, "bridge.json"));
    if (await file.exists()) return new Response(file, { headers: { "Cache-Control": "no-store" } });
  }
  const thumb = path.match(/^\/dev\/dailyportal-live\/thumbs\/(\w+\.(?:jpg|png))$/);
  if (thumb && bridge) {
    const file = Bun.file(join(bridge.appDir, "thumbs", thumb[1]));
    if (await file.exists()) return new Response(file);
  }
  if (path === "/dev/outbox" && request.method === "POST" && bridge && originAllowed(request)) {
    const body = await readJson(request);
    bridge.inject(Array.isArray(body.requests) ? (body.requests as Parameters<typeof bridge.inject>[0]) : []);
    return json({ success: true }, 200, request);
  }
  return null;
}

const server = serve({
  hostname: HOST,
  port: PORT,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/dev")) {
      const response = await devPreview(request, path);
      if (response) return response;
    }
    return route(request);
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
      companion: { version: VERSION, update: await checkForUpdate(), package: lastEnsure() },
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
setInterval(() => void refreshNotifications(), 15_000);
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

// One desktop notification per newer release; the panel keeps showing it.
let toldAbout = "";
const tellAboutUpdate = async () => {
  const update = await checkForUpdate();
  if (update && update.latest !== toldAbout) {
    toldAbout = update.latest;
    desktopNotify("ACE Daily Portal update", `Version ${update.latest} is available: download it from GitHub.`);
  }
};
setInterval(() => void tellAboutUpdate(), 6 * 60 * 60_000);
void tellAboutUpdate();

console.log(`ACE Daily Portal ${VERSION} on ${SELF} (port ${server.port})`);
