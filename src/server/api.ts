import { loadSession, markSessionExpired } from "./auth.ts";
import {
  fetchDailyRaces,
  registerForRace as acevoRegister,
  withdrawFromRace as acevoWithdraw,
  discoverRaceEndpoints,
  invalidateEventPages,
} from "./acevo.ts";
import type { DailyRace, ApiResponse, AuthSession } from "./types.ts";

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

// ----------------------------------------------------------------- race cache
//
// Reading acevo.gg takes one page for the list plus one per event, so every caller shares
// one cached copy: fresh for LIVE_FRESH_MS, then served as-is while a background refresh
// runs (stale-while-revalidate), and never two fetches at once. The cache belongs to one
// identity (a session's cookies, or "anonymous"), since signed-in pages show more.

const LIVE_FRESH_MS = 30_000;
const LIVE_MAX_STALE_MS = 10 * 60_000;
const ANON_KEY = "anonymous";

interface RaceCache {
  who: string;
  at: number;
  races: DailyRace[];
}

let raceCache: RaceCache | null = null;
let inFlight: { who: string; generation: number; promise: Promise<{ races?: DailyRace[]; error?: string }> } | null = null;
/**
 * Bumped by every register/withdraw. A fetch that started before a change read acevo.gg
 * before it happened: its result must not overwrite the cache, or a race the player just
 * withdrew from shows as registered again until the next refresh.
 */
let generation = 0;

function refresh(session: AuthSession | null): Promise<{ races?: DailyRace[]; error?: string }> {
  const who = session?.cookies || ANON_KEY;
  if (inFlight && inFlight.who === who && inFlight.generation === generation) return inFlight.promise;
  const startedAt = generation;
  const promise = fetchDailyRaces(session)
    .then((result) => {
      if (result.success && result.races) {
        if (startedAt === generation) raceCache = { who, at: Date.now(), races: result.races };
        return { races: result.races };
      }
      if (result.expired) {
        raceCache = null;
        markSessionExpired(); // the next call reads the public pages instead
      }
      return { error: result.error || "Could not reach acevo.gg" };
    })
    .finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
  inFlight = { who, generation: startedAt, promise };
  return promise;
}

/** Drop cached races (after a new sign-in or sign-out). */
export function invalidateRaceCache(): void {
  raceCache = null;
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
      Date.parse(r.startTime) + Math.max(r.durationMinutes, 30) * 60_000 > now
  );
}

const JOIN_RE = /^join:[\w.-]+:\d+\|[^\s"'<>]*$/;

/**
 * Put a join string on the Windows clipboard, for AC EVO's Paste button in the server
 * list. Only join strings: nothing else from a request ever reaches the clipboard.
 */
export async function copyJoinString(text: unknown): Promise<ApiResponse<{ copied: string }>> {
  if (typeof text !== "string" || !JOIN_RE.test(text)) return { success: false, error: "Not a server join string" };
  if (process.platform !== "win32") return { success: false, error: "Copying needs Windows" };
  const proc = Bun.spawn(["clip.exe"], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
  proc.stdin.write(text);
  proc.stdin.end();
  const code = await proc.exited;
  return code === 0 ? { success: true, data: { copied: text } } : { success: false, error: "Could not reach the clipboard" };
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
  const cache = raceCache && raceCache.who === who ? raceCache : null;
  const age = cache ? Date.now() - cache.at : Infinity;

  if (cache && age < freshMs && !raceServerDue(cache.races)) return { success: true, data: cache.races };
  if (cache && age < LIVE_MAX_STALE_MS) {
    void refresh(session); // answer now, refresh behind the scenes
    return { success: true, data: cache.races };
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

  const discovery = await discoverRaceEndpoints(session, acevoIds.eventId, acevoIds.raceId);
  if (discovery.error) return { success: false, error: discovery.error };
  if (discovery.registered) return { success: false, error: "You are already registered for this race." };
  if (!discovery.formDetails) return { success: false, error: "Registration is not open for this race." };
  return {
    success: true,
    data: {
      cars: discovery.formDetails.cars,
      selectedCarId: discovery.formDetails.selectedCarId,
    },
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
  if (!result.success) return { success: false, error: result.error };
  const race = raceCache?.races.find((r) => r.id === id);
  const cached = patchCachedRace(id, {
    status: "open",
    registeredSplit: null,
    registeredCount: Math.max(0, (race?.registeredCount ?? 1) - 1),
  });
  void refresh(session);
  return cached ? { success: true, data: cached } : getDailyRace(id);
}
