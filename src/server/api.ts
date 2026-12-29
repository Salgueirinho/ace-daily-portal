import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  registerForRace as acevoRegister,
  withdrawFromRace as acevoWithdraw,
  fetchDailyRaces,
  fetchMyResults,
  fetchRaceClassification,
  fetchRegisterForm,
  fetchSeriesStandings,
  invalidateEventPages,
} from "./acevo.ts";
import { loadSession, markSessionExpired } from "./auth.ts";
import { dataDir } from "./paths.ts";
import type {
  ApiResponse,
  AuthSession,
  DailyRace,
  DriverRatings,
  RaceClassification,
  RaceResultPage,
  SeriesStandings,
} from "./types.ts";

function parseAcevoId(compositeId: string): { eventId: string; raceId: string } | null {
  const match = compositeId.match(/^acevo-(\d+)-(\d+)$/);
  if (!match) return null;
  return { eventId: match[1], raceId: match[2] };
}

/** The stored session when it is usable, otherwise null (public data only). */
function signedInSession(): AuthSession | null {
  const session = loadSession();
  return session.authenticated && session.cookies ? session : null;
}

const SIGN_IN_NEEDED: ApiResponse<never> = {
  success: false,
  error: "Sign in to acevo.gg to register for races.",
  needsSignIn: true,
};

const SIGN_IN_NEEDED_RESULTS: ApiResponse<never> = {
  success: false,
  error: "Sign in to acevo.gg to see your results.",
  needsSignIn: true,
};

// ----------------------------------------------------------------- race cache
//
// Reading acevo.gg takes one page for the list plus one per event, so every caller shares
// one cached copy: fresh for LIVE_FRESH_MS, then served as-is while a background refresh
// runs (stale-while-revalidate), and never two fetches at once. The cache belongs to one
// identity (a session's cookies, or "anonymous"), since signed-in pages show more.

const LIVE_FRESH_MS = 30_000;
const LIVE_MAX_STALE_MS = 10 * 60_000;
const ANON_KEY = "anonymous";

// A shutdown or an offline start should still show the last race list. Signed-in rows can
// include registration state and server passwords, so the file is private (0600) and the
// identity is stored as a hash: never duplicate the session cookies on disk.
const RACE_CACHE_PATH = join(dataDir(), "races-cache.json");
const DISK_MAX_AGE_MS = 6 * 60 * 60_000;

/** Stable, non-reversible cache key: the cookies never reach races-cache.json. */
export function cacheIdentity(who: string): string {
  if (who === ANON_KEY) return ANON_KEY;
  return new Bun.CryptoHasher("sha256").update(who).digest("hex");
}

export interface CachedRaceList {
  at: number;
  races: DailyRace[];
}

interface RaceCache {
  who: string;
  at: number;
  races: DailyRace[];
}

let raceCache: RaceCache | null = null;
/** The last "the page markup changed" message; cleared by the next successful fetch. */
let parserStale: string | null = null;
/** The signed-in player's ratings from the last race-list fetch, keyed like the race cache. */
let ratingsCache: { who: string; ratings: DriverRatings } | null = null;
let inFlight: {
  who: string;
  generation: number;
  promise: Promise<{ races?: DailyRace[]; error?: string; stale?: boolean }>;
} | null = null;
/**
 * Bumped by every register/withdraw. A fetch that started before a change read acevo.gg
 * before it happened: its result must not overwrite the cache, or a race the player just
 * withdrew from shows as registered again until the next refresh.
 */
let generation = 0;

/** Parse a saved race list; only for the same identity and within the offline window. */
export function parseCachedRaces(text: string | null, who: string, now = Date.now()): CachedRaceList | null {
  if (!text) return null;
  try {
    const doc = JSON.parse(text) as { v?: unknown; who?: unknown; at?: unknown; races?: unknown };
    if (doc.v !== 1 || doc.who !== who || typeof doc.at !== "number" || !Number.isFinite(doc.at)) return null;
    if (!Array.isArray(doc.races)) return null;
    if (now - doc.at > DISK_MAX_AGE_MS || doc.at > now + 60_000) return null;

    const races = doc.races.filter((race): race is DailyRace => {
      const candidate = race as Partial<DailyRace> | null;
      return Boolean(
        candidate &&
          typeof candidate.id === "string" &&
          typeof candidate.series === "string" &&
          typeof candidate.startTime === "string",
      );
    });
    if (doc.races.length > 0 && races.length === 0) return null;
    return { at: doc.at, races };
  } catch {
    return null;
  }
}

function readDiskCache(who: string): CachedRaceList | null {
  try {
    return parseCachedRaces(readFileSync(RACE_CACHE_PATH, "utf-8"), cacheIdentity(who));
  } catch {
    return null;
  }
}

function writeDiskCache(who: string, races: DailyRace[]): void {
  const temporary = `${RACE_CACHE_PATH}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ v: 1, who: cacheIdentity(who), at: Date.now(), races }), { mode: 0o600 });
    renameSync(temporary, RACE_CACHE_PATH);
  } catch {
    // A full disk or a locked file must not break the race list.
  }
}

/** How the last read of acevo.gg went. "changed": it answered with pages the portal cannot read. */
export type AcevoHealth = "unknown" | "ok" | "unreachable" | "changed";
let health: AcevoHealth = "unknown";

export function acevoHealth(): AcevoHealth {
  return health;
}

function refresh(session: AuthSession | null): Promise<{ races?: DailyRace[]; error?: string; stale?: boolean }> {
  const who = session?.cookies || ANON_KEY;
  if (inFlight && inFlight.who === who && inFlight.generation === generation) return inFlight.promise;
  const startedAt = generation;
  const promise = fetchDailyRaces(session)
    .then((result) => {
      // An expired session is an answer too: the public pages are read next.
      if (!result.expired) health = result.success ? "ok" : result.stale ? "changed" : "unreachable";
      if (result.success && result.races) {
        parserStale = null;
        if (startedAt === generation) {
          raceCache = { who, at: Date.now(), races: result.races };
          writeDiskCache(who, result.races);
          ratingsCache = result.ratings && who !== ANON_KEY ? { who, ratings: result.ratings } : null;
        }
        return { races: result.races };
      }
      if (result.stale) {
        parserStale = result.error || "acevo.gg's pages changed; the portal needs an update.";
      }
      if (result.expired) {
        raceCache = null;
        markSessionExpired(); // the next call reads the public pages instead
      }
      return { error: result.error || "Could not reach acevo.gg", stale: result.stale };
    })
    .finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
  inFlight = { who, generation: startedAt, promise };
  return promise;
}

/** Drop cached races and results (after a new sign-in or sign-out). */
export function invalidateRaceCache(): void {
  raceCache = null;
  ratingsCache = null;
  parserStale = null;
  resultsCache.clear();
  classificationCache.clear();
  standingsCache.clear();
  invalidateEventPages();
}

/** Start fetching in the background so the first look is instant. */
export function warmRaceCache(): void {
  void refresh(signedInSession());
}

function patchCachedRace(id: string, patch: Partial<DailyRace>): DailyRace | undefined {
  generation++; // fetches already running predate this change
  const race = raceCache?.races.find((r) => r.id === id);
  if (race) Object.assign(race, patch);
  if (raceCache) raceCache.at = Date.now() - LIVE_FRESH_MS; // stale: served as-is while it refreshes
  return race;
}

/**
 * True while one of your races should have its server by now but the cached list does
 * not show it yet: the list then refreshes on every look (fetchRaceServer limits the
 * actual page reads to one per 15 s), so JOIN RACE appears as soon as acevo.gg has it.
 */
function raceServerDue(races: DailyRace[], now = Date.now()): boolean {
  return races.some(
    (r) =>
      r.status === "registered" &&
      !r.raceServer &&
      r.raceServerOpensAt !== undefined &&
      Date.parse(r.raceServerOpensAt) <= now &&
      Date.parse(r.startTime) + Math.max(r.durationMinutes, 30) * 60_000 > now,
  );
}

// -------------------------------------------------------------- results cache
//
// Finished races do not change, so the history, classifications and standings are cached
// much longer than the live race list. The history is per identity (page numbers differ
// for another account); classifications and standings are public.

const RESULTS_FRESH_MS = 2 * 60_000;
const CLASSIFICATION_FRESH_MS = 10 * 60_000;
const STANDINGS_FRESH_MS = 5 * 60_000;

const resultsCache = new Map<string, { at: number; data: RaceResultPage }>();
const classificationCache = new Map<string, { at: number; data: RaceClassification }>();
const standingsCache = new Map<string, { at: number; data: SeriesStandings }>();

/** A page number from a query string, kept inside a sane range. */
function safePage(page: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.max(1, Math.min(100, Math.floor(page)));
}

/** The signed-in player's finished races, newest first. Needs a sign-in. */
export async function listMyResults(page = 1): Promise<ApiResponse<RaceResultPage>> {
  const session = signedInSession();
  if (!session) return SIGN_IN_NEEDED_RESULTS;

  const wanted = safePage(page);
  const key = `${cacheIdentity(session.cookies || ANON_KEY)}:${wanted}`;
  const hit = resultsCache.get(key);
  if (hit && Date.now() - hit.at < RESULTS_FRESH_MS) return { success: true, data: hit.data };

  const result = await fetchMyResults(session, wanted);
  if (result.expired) {
    resultsCache.clear();
    markSessionExpired();
    return { success: false, error: result.error, needsSignIn: true };
  }
  if (!result.data) {
    if (hit) {
      return {
        success: true,
        data: hit.data,
        warning: "acevo.gg is unreachable. Showing the last results loaded in this session.",
      };
    }
    return { success: false, error: result.error || "Could not load your results" };
  }

  const data: RaceResultPage = { ...result.data, page: wanted };
  resultsCache.set(key, { at: Date.now(), data });
  return { success: true, data };
}

const NUMERIC_ID = /^\d+$/;

/** A finished race's full classification. Public. */
export async function getRaceClassification(ids: {
  eventId: string;
  raceId: string;
  classId: string;
}): Promise<ApiResponse<RaceClassification>> {
  if (!NUMERIC_ID.test(ids.eventId) || !NUMERIC_ID.test(ids.raceId) || !NUMERIC_ID.test(ids.classId)) {
    return { success: false, error: "Race result not found" };
  }

  const key = `${ids.eventId}:${ids.raceId}:${ids.classId}`;
  const hit = classificationCache.get(key);
  if (hit && Date.now() - hit.at < CLASSIFICATION_FRESH_MS) return { success: true, data: hit.data };

  const session = signedInSession() || { authenticated: false };
  const result = await fetchRaceClassification(session, ids);
  if (!result.data) {
    if (hit)
      return {
        success: true,
        data: hit.data,
        warning: "acevo.gg is unreachable. Showing the last classification loaded.",
      };
    return { success: false, error: result.error || "Could not load the race classification" };
  }

  classificationCache.set(key, { at: Date.now(), data: result.data });
  return { success: true, data: result.data };
}

/** Season standings for an event and class. Public. */
export async function getSeriesStandings(ids: {
  eventId: string;
  classId: string;
  page?: number;
}): Promise<ApiResponse<SeriesStandings>> {
  if (!NUMERIC_ID.test(ids.eventId) || !NUMERIC_ID.test(ids.classId)) {
    return { success: false, error: "Series not found" };
  }

  const wanted = safePage(ids.page ?? 1);
  const key = `${ids.eventId}:${ids.classId}:${wanted}`;
  const hit = standingsCache.get(key);
  if (hit && Date.now() - hit.at < STANDINGS_FRESH_MS) return { success: true, data: hit.data };

  const session = signedInSession() || { authenticated: false };
  const result = await fetchSeriesStandings(session, ids, wanted);
  if (!result.data) {
    if (hit)
      return { success: true, data: hit.data, warning: "acevo.gg is unreachable. Showing the last standings loaded." };
    return { success: false, error: result.error || "Could not load the standings" };
  }

  standingsCache.set(key, { at: Date.now(), data: result.data });
  return { success: true, data: result.data };
}

const JOIN_RE = /^join:[\w.-]+:\d+\|[^\s"'<>]*$/;

/** Clipboard writers per platform, tried in order. */
export function clipboardCommands(platform: NodeJS.Platform = process.platform): string[][] {
  if (platform === "win32") return [["clip.exe"]];
  return [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]];
}

/** clip.exe reads its input in the console code page unless it is UTF-16 (✓ and ç would break). */
export function clipboardBytes(text: string, platform: NodeJS.Platform = process.platform): Uint8Array {
  return Buffer.from(text, platform === "win32" ? "utf16le" : "utf-8");
}

/**
 * Put text on the system clipboard. Diagnostics reuse this with text the server itself
 * generated; nothing arbitrary from a request reaches it (see copyJoinString).
 */
export async function copyText(text: string): Promise<{ success: boolean; error?: string }> {
  for (const command of clipboardCommands()) {
    try {
      const proc = Bun.spawn(command, { stdin: "pipe", stdout: "ignore", stderr: "ignore", windowsHide: true });
      proc.stdin.write(clipboardBytes(text));
      proc.stdin.end();
      if ((await proc.exited) === 0) return { success: true };
    } catch {
      // not installed: try the next writer
    }
  }

  const hint = process.platform === "linux" ? " Install wl-clipboard, xclip or xsel." : "";
  return { success: false, error: `Could not reach the clipboard.${hint}` };
}

/**
 * Put a join string on the clipboard, for AC EVO's Paste button in the server list.
 * Only join strings: nothing else from a request ever reaches the clipboard.
 */
export async function copyJoinString(text: unknown): Promise<ApiResponse<{ copied: string }>> {
  if (typeof text !== "string" || !JOIN_RE.test(text)) return { success: false, error: "Not a server join string" };
  const copied = await copyText(text);
  if (!copied.success) return { success: false, error: copied.error };
  return { success: true, data: { copied: text } };
}

/**
 * Upcoming acevo.gg daily races. Public without a session; signed in, they also carry the
 * player's registrations. `freshMs`: how old the cached list may be before a background
 * refresh starts (the in-game heartbeat passes a longer one).
 */
export async function listDailyRaces(options: { freshMs?: number } = {}): Promise<ApiResponse<DailyRace[]>> {
  const freshMs = options.freshMs ?? LIVE_FRESH_MS;
  let session = signedInSession();
  const who = session?.cookies || ANON_KEY;
  let cache = raceCache && raceCache.who === who ? raceCache : null;

  // Nothing in memory (a restart): seed from the last saved list so the first look is
  // instant, then let the normal freshness rules refresh it.
  if (!cache) {
    const saved = readDiskCache(who);
    if (saved) cache = raceCache = { who, ...saved };
  }
  const age = cache ? Date.now() - cache.at : Infinity;
  // A earlier refresh may have found changed markup; keep saying so while old data shows.
  const staleNote = parserStale ? { warning: parserStale, stale: true } : {};

  if (cache && age < freshMs && !raceServerDue(cache.races)) {
    return { success: true, data: cache.races, ...staleNote };
  }
  if (cache && age < LIVE_MAX_STALE_MS) {
    void refresh(session); // answer now, refresh behind the scenes
    return { success: true, data: cache.races, ...staleNote };
  }

  let result = await refresh(session);
  if (!result.races && session && !signedInSession()) {
    // The session just expired: still show the public schedule.
    session = null;
    result = await refresh(null);
  }
  if (result.races) {
    const expired = !signedInSession() && loadSession().expired;
    return {
      success: true,
      data: result.races,
      warning: expired ? "Your acevo.gg sign-in has expired. Sign in again to register." : undefined,
    };
  }

  // acevo.gg's markup changed. Old data is still better than an empty screen, but the
  // warning (and the diagnostics button) must be visible.
  if (result.stale) {
    const staleWho = signedInSession()?.cookies || ANON_KEY;
    const staleSaved = readDiskCache(staleWho);
    if (staleSaved && staleSaved.races.length) {
      return { success: true, data: staleSaved.races, warning: result.error, stale: true };
    }
    return { success: false, error: result.error, stale: true };
  }

  // acevo.gg is unreachable. Prefer a list saved for whoever is signed in now (the session
  // may have expired during the attempt), and say it is stale.
  const fallbackWho = signedInSession()?.cookies || ANON_KEY;
  const saved = readDiskCache(fallbackWho);
  if (saved && saved.races.length) {
    return {
      success: true,
      data: saved.races,
      warning: "acevo.gg is unreachable. Showing the last race list saved on this PC.",
    };
  }
  return { success: false, error: `Could not reach acevo.gg: ${result.error}` };
}

export async function getDailyRace(id: string): Promise<ApiResponse<DailyRace>> {
  const list = await listDailyRaces();
  const race = list.data?.find((r) => r.id === id);
  if (race) return { success: true, data: race };
  return { success: false, error: list.error || "Race not found" };
}

export async function getRegistrationForm(id: string): Promise<
  ApiResponse<{
    cars: Array<{ id: string; name: string }>;
    selectedCarId: string;
  }>
> {
  const session = signedInSession();
  if (!session) return SIGN_IN_NEEDED;
  const acevoIds = parseAcevoId(id);
  if (!acevoIds) return { success: false, error: "Race not found" };

  // The event page already gave us the form's address; fetching it directly skips a
  // multi-second event-page round trip and makes the car picker open immediately.
  const cached = raceCache?.races.find((r) => r.id === id);
  if (cached?.status === "registered") {
    return { success: false, error: "You are already registered for this race." };
  }
  const formPath =
    cached?.acevoRegisterFormPath ||
    "/user_championships/new?championship_id=" +
      encodeURIComponent(acevoIds.eventId) +
      "&offcanvas=true&registerable_id=" +
      encodeURIComponent(acevoIds.raceId) +
      "&registerable_type=Race";
  const form = await fetchRegisterForm(session, formPath);
  if (!form.data) return { success: false, error: form.error || "Registration is not open for this race." };
  return {
    success: true,
    data: { cars: form.data.cars, selectedCarId: form.data.selectedCarId },
  };
}

export async function registerForRace(id: string, carId?: string): Promise<ApiResponse<DailyRace>> {
  const session = signedInSession();
  if (!session) return SIGN_IN_NEEDED;
  const acevoIds = parseAcevoId(id);
  if (!acevoIds) return { success: false, error: "Race not found" };

  const result = await acevoRegister(session, acevoIds.eventId, acevoIds.raceId, carId);
  if (!result.success) return { success: false, error: result.error };
  // Show the change at once; confirm it against acevo.gg in the background.
  const race = raceCache?.races.find((r) => r.id === id);
  const cached = patchCachedRace(id, { status: "registered", registeredCount: (race?.registeredCount ?? 0) + 1 });
  void refresh(session);
  return cached ? { success: true, data: cached } : getDailyRace(id);
}

export async function withdrawFromRace(id: string): Promise<ApiResponse<DailyRace>> {
  const session = signedInSession();
  if (!session) return SIGN_IN_NEEDED;
  const acevoIds = parseAcevoId(id);
  if (!acevoIds) return { success: false, error: "Race not found" };

  const result = await acevoWithdraw(session, acevoIds.eventId, acevoIds.raceId);
  if (!result.success) {
    // Make the two cases explicit instead of leaving the player to guess.
    const race = raceCache?.races.find((r) => r.id === id);
    const closes = race?.registrationCloses ? Date.parse(race.registrationCloses) : 0;
    if (closes && Date.now() >= closes && result.error?.includes("has not enabled withdrawal")) {
      return { success: false, error: "The grid is locked, so withdrawal is closed for this race." };
    }
    return { success: false, error: result.error };
  }
  const race = raceCache?.races.find((r) => r.id === id);
  const cached = patchCachedRace(id, {
    status: "open",
    registeredSplit: null,
    registeredCount: Math.max(0, (race?.registeredCount ?? 1) - 1),
  });
  void refresh(session);
  return cached ? { success: true, data: cached } : getDailyRace(id);
}

/**
 * The signed-in player's grid and safety rating, as of the last race-list fetch, or null
 * (signed out, or not fetched yet). Never another session's: the cache is keyed by cookies.
 */
export function driverRatings(): DriverRatings | null {
  const session = signedInSession();
  return session?.cookies && ratingsCache?.who === session.cookies ? ratingsCache.ratings : null;
}
