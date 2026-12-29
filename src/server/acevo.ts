import { parse } from "node-html-parser";
import { fetchWithRetry } from "./http.ts";
import type {
  AuthSession,
  DailyRace,
  DriverRatings,
  GameServer,
  RaceClassification,
  RaceClassificationRow,
  RaceResult,
  RaceResultPage,
  RaceSessions,
  SeriesStandings,
  SessionLength,
  StandingsRow,
} from "./types.ts";

const ACEVO_BASE = "https://acevo.gg";

/** No session: what anybody sees on acevo.gg. */
export const ANONYMOUS: AuthSession = { authenticated: false };

function getHeaders(session: AuthSession): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };
  if (session.cookies) {
    headers.Cookie = session.cookies;
  }
  return headers;
}

/**
 * The address of an acevo.gg page. Some paths come from links in its pages, and requests carry
 * the player's cookies, so anything that would lead to another site is refused.
 */
export function acevoUrl(path: string): string {
  const url = new URL(path, ACEVO_BASE);
  if (url.origin !== ACEVO_BASE) throw new Error("acevo.gg linked to another site");
  return url.href;
}

async function fetchHtml(
  path: string,
  session: AuthSession,
  extraHeaders?: Record<string, string>,
): Promise<{ ok: boolean; html: string; url: string; headers: Headers }> {
  const url = acevoUrl(path);
  const headers = { ...getHeaders(session), ...extraHeaders };
  const res = await fetchWithRetry(url, { headers }, { attempts: 3, timeoutMs: 15_000 });
  const html = await res.text();
  return { ok: res.ok, html, url: res.url, headers: res.headers };
}

/**
 * Signed-out acevo.gg pages carry a "Login" button posting to /users/auth/steam; a page
 * fetched with valid session cookies does not.
 */
export function isSignedInHtml(html: string): boolean {
  return !/href="\/users\/auth\/steam"/i.test(html);
}

export class SessionExpiredError extends Error {
  constructor() {
    super("Your acevo.gg sign-in has expired. Sign in again.");
    this.name = "SessionExpiredError";
  }
}

/**
 * Raised when the page loaded but the markup the portal reads is gone. This is different
 * from "no races today": the page has the links/data, but not in the shape these selectors
 * expect, so an empty list would be a lie. The message is shown to the player (and points
 * at the diagnostics button), so keep it actionable.
 */
export class ParserStaleError extends Error {
  constructor(page: string, detail: string) {
    super(
      `acevo.gg's ${page} page no longer looks the way the portal expects (${detail}). ` +
        "The portal probably needs an update: copy diagnostics from the footer and open an issue.",
    );
    this.name = "ParserStaleError";
  }
}

// Event pages are read by the race list, the register form and register/withdraw in
// quick succession; a short cache turns three identical fetches into one. Signed-in and
// anonymous pages differ (registration state), so the session is part of the key.
const EVENT_PAGE_TTL_MS = 20_000;
const eventPageCache = new Map<string, { at: number; html: Promise<string> }>();

function fetchEventPage(session: AuthSession, eventId: string): Promise<string> {
  const key = `${session.cookies ? "user" : "anon"}:${eventId}`;
  const hit = eventPageCache.get(key);
  if (hit && Date.now() - hit.at < EVENT_PAGE_TTL_MS) return hit.html;
  const html = fetchHtml(`/events/${eventId}`, session).then((res) => {
    if (!res.ok) throw new Error(`acevo.gg answered ${res.url} with an error`);
    return res.html;
  });
  eventPageCache.set(key, { at: Date.now(), html });
  html.catch(() => eventPageCache.delete(key));
  return html;
}

/**
 * Registrations seen while their race was upcoming, by race id. If a started race's row
 * drops both the `user_registered` class and the registration link, this keeps it yours
 * (and its race server reachable) until it ends. A row that reads open or closed again
 * (a withdrawal) forgets it; a sign-in change clears it with the event pages.
 */
const knownRegistrations = new Map<string, string>();

export function rememberRegistrations(races: DailyRace[], now = Date.now()): void {
  for (const race of races) {
    const id = race.acevoRaceId;
    if (!id) continue;
    if (race.status === "registered" && race.acevoRegistrationPath) {
      knownRegistrations.set(id, race.acevoRegistrationPath);
    } else if (race.status === "in_progress") {
      const path = knownRegistrations.get(id);
      const end = Date.parse(race.startTime) + Math.max(race.durationMinutes, 30) * 60_000;
      if (path && end > now) {
        race.status = "registered";
        race.acevoRegistrationPath = path;
        race.acevoRegisterFormPath = undefined;
      }
    } else {
      knownRegistrations.delete(id);
    }
  }
}

/** Forget cached event pages after a change (register/withdraw) or a new sign-in. */
export function invalidateEventPages(eventId?: string): void {
  if (!eventId) {
    eventPageCache.clear();
    knownRegistrations.clear();
    return;
  }
  eventPageCache.delete(`user:${eventId}`);
  eventPageCache.delete(`anon:${eventId}`);
}

/** Check cookies against acevo.gg before keeping them. */
export async function checkSession(
  cookies: string,
): Promise<{ signedIn: boolean; eventCount?: number; error?: string }> {
  try {
    const { ok, html } = await fetchHtml("/daily-races", { authenticated: true, cookies });
    if (!ok) return { signedIn: false, error: "acevo.gg did not answer normally; try again in a moment." };
    if (!isSignedInHtml(html)) return { signedIn: false, error: "acevo.gg says these cookies are not signed in." };
    return { signedIn: true, eventCount: parseEventCards(html).length };
  } catch (err) {
    return { signedIn: false, error: `Could not reach acevo.gg: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function extractCsrfToken(html: string): string | null {
  const match = html.match(/<meta name="csrf-token" content="([^"]+)"/);
  if (match) return match[1];
  const formMatch = html.match(/<input[^>]*name="authenticity_token"[^>]*value="([^"]+)"/);
  return formMatch?.[1] ?? null;
}

// --------------------------------------------------------------- selectors
//
// The markup contract with acevo.gg. Every selector the parsers below use lives here, and
// `tests/selectors.test.ts` asserts that each one still matches its committed fixture. When
// acevo.gg redesigns a page, the parser and its fixture change together; otherwise the test
// fails instead of the race list quietly going empty.

const RESULTS_HISTORY_TABLE = "table.admin-results-table";
const RESULTS_TABLE = "table.table-results";

const DAILY_SELECTORS = {
  card: ".event-card",
  cardLink: "h3.display-200 a",
  eventLink: "a[href^='/events/']",
  label: "dt",
  picture: ".card-image-expanded",
  logo: ".championship-logo img",
  notes: ".event-notes",
  hidden: ".sr-only, .visually-hidden",
  // The Practice / Qualifying / Race boxes: "3 min", "20 min" or "3 laps" over a label.
  session: ".card.text-center",
  sessionValue: ".title-400",
  sessionLabel: ".label",
} as const;

const EVENT_SELECTORS = {
  row: "tr[id^='race']",
  rowMarker: "[id^='race']",
  raceLink: "a[href*='race_id=']",
  start: "time",
  status: ".race-status",
  badge: ".registrations-badge",
  track: ".track-name",
  registration: "a[href^='/user_championships/']",
  schedule: ".event-schedule-table",
  practiceButton: ".copy-to-clipboard[data-value]",
  lobbyName: "dl .ff-code",
  lobbyFallback: "span",
  serverDetails: "[class*='-server-details']",
  // The registration page's countdown card: its COPY DETAILS button carries the race server's join string.
  raceServerJoin: ".event-countdown-card .copy-to-clipboard[data-value]",
  serverField: (suffix: string) => `span[class*='-server-${suffix}']`,
  countdownUnit: "[data-unit]",
  countdown: "[data-countdown-target]",
} as const;

const HISTORY_SELECTORS = {
  table: RESULTS_HISTORY_TABLE,
  next: "a.page-link[rel='next']",
  date: "time[datetime]",
  round: ".round-name a",
  series: ".event-name a",
  position: ".badge-overlay",
  external: "a[href*='thesimgrid.com']",
} as const;

const CLASSIFICATION_SELECTORS = {
  table: RESULTS_TABLE,
  title: "h1",
  bodyRow: "tbody tr",
  cell: "td",
  driver: "a.entrant-name",
  vehicle: "small span[title]",
  info: "dl.info-block dt",
  metric: "i[title]",
  rating: "span.fw-bold",
  safety: "span[title='Safety Rating']",
  cleanVotes: ".vote-counts .clean",
  crashyVotes: ".vote-counts .crashy",
  lapCode: "code",
} as const;

const STANDINGS_SELECTORS = {
  table: RESULTS_TABLE,
  title: "h1",
  header: "thead th, thead td",
  bodyRow: "tbody tr",
  cell: "td",
  driver: "a.entrant-name",
  roundCell: ".show_positions",
  roundPoints: ".show_points",
  gridRating: "span[title^='Grid Rating']",
  safety: "span[title='Safety Rating']",
} as const;

const FORM_SELECTORS = {
  form: "form[action='/user_championships']",
  input: "input",
  select: "select",
  option: "option",
  selectedOption: "option[selected]",
  disclaimer: "input#behavioral_disclaimer",
} as const;

const REGISTRATION_SELECTORS = {
  raceRow: (raceId: string) => `#race${raceId}`,
  status: ".race-status",
  info: "a.btn[href*='/user_championships/']",
  register: "a[data-remote-offcanvas-url*='/user_championships/new']",
  withdraw: "a[data-method='delete']",
} as const;

/** Exported for `tests/selectors.test.ts`: the fixture is part of the contract too. */
/** The signed-in header's profile button: grid rating and safety rating badges. */
const PROFILE_SELECTORS = {
  menu: ".profile-dropdown",
  gridRating: ".grid-rating",
  safetyRating: "[title='Safety Rating']",
} as const;

export const ACEVO_SELECTORS = {
  daily: DAILY_SELECTORS,
  profile: PROFILE_SELECTORS,
  event: EVENT_SELECTORS,
  history: HISTORY_SELECTORS,
  classification: CLASSIFICATION_SELECTORS,
  standings: STANDINGS_SELECTORS,
  form: FORM_SELECTORS,
  registration: REGISTRATION_SELECTORS,
} as const;

// ----------------------------------------------------------- driver ratings
//
// Every signed-in page has a profile button in the header with the player's grid rating
// ("2,809", rank in the tooltip: "Grid Rating: Silver") and safety rating ("SR 40.62").

function numberIn(text: string): number | null {
  const match = text.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

/**
 * The player's ratings from a signed-in page's header, or null when the page has no profile
 * button (signed out). Ratings are extra: a badge that stops parsing is left out (null) rather
 * than failing the race list, and the stale-markup test keeps that from going unnoticed.
 */
export function parseDriverRatings(html: string): DriverRatings | null {
  const menu = parse(html).querySelector(PROFILE_SELECTORS.menu);
  if (!menu) return null;
  const gridEl = menu.querySelector(PROFILE_SELECTORS.gridRating);
  const safetyEl = menu.querySelector(PROFILE_SELECTORS.safetyRating);
  const grid = gridEl ? numberIn(gridEl.text) : null;
  const safety = safetyEl ? numberIn(safetyEl.text) : null;
  if (grid === null && safety === null) return null;
  const rank = (gridEl?.getAttribute("title") || "").match(/:\s*([A-Za-z]+)/)?.[1] ?? null;
  return { grid, gridRank: rank, safety };
}

// --------------------------------------------------------------- daily races
//
// /daily-races lists one card per event (series): name, class, track, picture. The races
// themselves, with their driver counts, are on each event's page: one table row per race
// with its start time, a status class and a "registrations" badge (shown only when at
// least one driver has joined). Both pages are public; signed in, the rows also say which
// races the player is registered for.

export interface EventMeta {
  eventId: string;
  series: string;
  description: string;
  carClass: string;
  track: string;
  trackLayout: string;
  conditions: string;
  thumbnail: string;
  sessions?: RaceSessions | null;
}

/**
 * The card's session boxes. Extra information: boxes that stop parsing leave `sessions` null
 * (the portal then shows nothing for them) instead of failing the race list.
 */
function cardSessions(card: ReturnType<typeof parse>): RaceSessions | null {
  const sessions: RaceSessions = { practice: null, qualifying: null, race: null };
  for (const box of card.querySelectorAll(DAILY_SELECTORS.session)) {
    const label = box.querySelector(DAILY_SELECTORS.sessionLabel)?.text.trim().toLowerCase() ?? "";
    const text = (box.querySelector(DAILY_SELECTORS.sessionValue)?.text ?? "").replace(/\s+/g, " ").trim();
    const match = text.match(/^(\d+)\s*(min|mins|minutes?|laps?)\b/i);
    if (!match) continue;
    const length: SessionLength = { value: Number(match[1]), unit: /^lap/i.test(match[2]) ? "laps" : "min" };
    if (label === "practice") sessions.practice = length;
    else if (label === "qualifying") sessions.qualifying = length;
    else if (label === "race") sessions.race = length;
  }
  return sessions.practice || sessions.qualifying || sessions.race ? sessions : null;
}

function splitTrack(text: string): [string, string] {
  const clean = text.replace(/\s+/g, " ").trim();
  const at = clean.lastIndexOf(" - ");
  return at > 0 ? [clean.slice(0, at), clean.slice(at + 3)] : [clean, ""];
}

function cardField(card: ReturnType<typeof parse>, label: string): string {
  for (const dt of card.querySelectorAll(DAILY_SELECTORS.label)) {
    if (dt.text.trim().toLowerCase() === label.toLowerCase()) {
      return (dt.nextElementSibling?.text ?? "").replace(/\s+/g, " ").trim();
    }
  }
  return "";
}

export function parseEventCards(html: string): EventMeta[] {
  const root = parse(html);
  const cards = root.querySelectorAll(DAILY_SELECTORS.card);
  const events: EventMeta[] = [];
  for (const card of cards) {
    const link = card.querySelector(DAILY_SELECTORS.cardLink) || card.querySelector(DAILY_SELECTORS.eventLink);
    const eventId = link?.getAttribute("href")?.match(/\/events\/(\d+)/)?.[1] ?? "";
    if (!eventId || events.some((e) => e.eventId === eventId)) continue;

    const [track, trackLayout] = splitTrack(cardField(card, "Track"));
    const style = card.querySelector(DAILY_SELECTORS.picture)?.getAttribute("style") ?? "";
    const picture =
      style.match(/url\('([^']+)'\)/)?.[1] ?? card.querySelector(DAILY_SELECTORS.logo)?.getAttribute("src") ?? "";
    const notes = card.querySelector(DAILY_SELECTORS.notes);
    notes?.querySelectorAll(DAILY_SELECTORS.hidden).forEach((el) => el.remove());

    events.push({
      eventId,
      series: link?.text.replace(/\s+/g, " ").trim() ?? "",
      description: notes?.text.replace(/\s+/g, " ").trim() ?? "",
      carClass: cardField(card, "Class"),
      track,
      trackLayout,
      conditions: cardField(card, "Conditions"),
      thumbnail: picture,
      sessions: cardSessions(card),
    });
  }

  // No cards is fine on a quiet day, but event links without cards means the card markup
  // changed and an empty list would hide the races.
  if (!events.length && root.querySelectorAll(DAILY_SELECTORS.eventLink).length > 0) {
    throw new ParserStaleError("daily races", "event links but no event cards");
  }
  return events;
}

/** acevo.gg race-status classes -> our status. */
export function mapStatus(statusClass: string, startMs: number, now: number): DailyRace["status"] | "drop" {
  if (/user_registered/.test(statusClass)) return "registered";
  if (/race_complete|results_published|cancelled/.test(statusClass)) return "drop";
  if (/registration_available/.test(statusClass)) return "open";
  if (/window_not_yet_open/.test(statusClass)) return "scheduled";
  if (/window_closed|in_progress|started/.test(statusClass)) return startMs <= now ? "in_progress" : "closed";
  return startMs <= now ? "in_progress" : "closed";
}

// ------------------------------------------------------------------- servers
//
// Every event page lists its practice lobbies ("Open to everyone. No need to register"):
// a lobby name, a password and a Copy Details button whose data-value is the game's join
// string, "join:ip:port|password". The page repeats the sidebar for small screens, hence
// the de-duplication.
//
// The race server is per registration, on /user_championships/:id. Until it opens, the
// name and password are countdowns (data-countdown-target = seconds to go); acevo.gg then
// pushes the details live over its RaceServerReadyChannel, and a fresh page load renders
// them, with the join string on the .seasons-split-<id>-server-details button.

const JOIN_RE = /^join:[\w.-]+:\d+\|[^\s"'<>]*$/;

function cleanText(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function passwordOf(join: string): string {
  return join.slice(join.indexOf("|") + 1);
}

export function parsePracticeServers(html: string): GameServer[] {
  const root = parse(html);
  const servers: GameServer[] = [];
  for (const button of root.querySelectorAll(EVENT_SELECTORS.practiceButton)) {
    const join = button.getAttribute("data-value")?.trim() ?? "";
    if (!JOIN_RE.test(join) || servers.some((s) => s.join === join)) continue;
    if (/seasons-split-\d+-server-details/.test(button.getAttribute("class") ?? "")) continue; // a race server
    // Event page: <div><dl>Lobby Name / Password</dl><button/></div>.
    // Registration page: <li><span>name</span><button/></li>.
    const box = button.parentNode;
    const name =
      cleanText(box?.querySelector(EVENT_SELECTORS.lobbyName)?.text) ||
      cleanText(box?.querySelector(EVENT_SELECTORS.lobbyFallback)?.text) ||
      "Practice server";
    servers.push({ name, password: passwordOf(join), join });
  }
  return servers;
}

export interface RaceServerInfo {
  server: GameServer | null;
  /** When acevo.gg reveals the server, if it has not yet. */
  opensAt: string | null;
}

export function parseRaceServer(html: string, now = Date.now()): RaceServerInfo {
  const root = parse(html);
  // Older pages had a dedicated server-details button; current ones put the join string on the
  // countdown card's COPY DETAILS button (the practice lobbies' buttons live elsewhere).
  const details =
    root.querySelector(EVENT_SELECTORS.serverDetails) ?? root.querySelector(EVENT_SELECTORS.raceServerJoin);
  const join = details?.getAttribute("data-value")?.trim() ?? "";
  const field = (suffix: string) => {
    const el = root.querySelector(EVENT_SELECTORS.serverField(suffix));
    return el && !el.querySelector(EVENT_SELECTORS.countdownUnit) ? cleanText(el.text) : "";
  };
  const name = field("name");
  const password = field("password");

  if (JOIN_RE.test(join) || (name && password)) {
    return {
      server: {
        name: name || "Race server",
        password: password || (join ? passwordOf(join) : ""),
        join: JOIN_RE.test(join) ? join : "",
      },
      opensAt: null,
    };
  }
  const seconds = Number(root.querySelector(EVENT_SELECTORS.countdown)?.getAttribute("data-countdown-target"));
  return { server: null, opensAt: Number.isFinite(seconds) ? new Date(now + seconds * 1000).toISOString() : null };
}

// A registration page is read once to learn when its server opens, then again only around
// that moment; once the server is known it does not change.
const RACE_SERVER_RETRY_MS = 15_000;
const raceServerCache = new Map<string, { at: number; info: RaceServerInfo }>();

export async function fetchRaceServer(session: AuthSession, registrationPath: string): Promise<RaceServerInfo> {
  const now = Date.now();
  const hit = raceServerCache.get(registrationPath);
  if (hit) {
    if (hit.info.server) return hit.info;
    const opensAt = hit.info.opensAt ? Date.parse(hit.info.opensAt) : 0;
    if (opensAt - now > 20_000 || now - hit.at < RACE_SERVER_RETRY_MS) return hit.info;
  }
  const res = await fetchHtml(registrationPath, session);
  if (!res.ok) return hit?.info ?? { server: null, opensAt: null };
  const info = parseRaceServer(res.html);
  raceServerCache.set(registrationPath, { at: now, info });
  return info;
}

/** `/user_championships/9876` is a registration; `/user_championships/new?...` is not. */
function isRegistrationPath(href: string): boolean {
  return /^\/user_championships\/\d+(?:[/?#]|$)/.test(href);
}

export function parseEventRaces(html: string, meta: EventMeta, now = Date.now()): DailyRace[] {
  const root = parse(html);
  const practiceServers = parsePracticeServers(html);
  const duration = Number(html.match(/(\d+)\s*min\+?\s*to complete/i)?.[1] ?? 0);
  const window = html.match(/opens\s+(\d+)\s+hours?\s+and\s+closes\s+(\d+)\s+(second|minute)s?\s+before/i);
  const opensBeforeMs = window ? Number(window[1]) * 3_600_000 : 0;
  const closesBeforeMs = window ? Number(window[2]) * (window[3].toLowerCase() === "minute" ? 60_000 : 1_000) : 0;

  const races: DailyRace[] = [];
  const rows = root.querySelectorAll(EVENT_SELECTORS.row);
  for (const row of rows) {
    const raceId = row.getAttribute("id")?.match(/race(\d+)/)?.[1];
    const startTime = row.querySelector(EVENT_SELECTORS.start)?.getAttribute("datetime");
    if (!raceId || !startTime) continue;
    const startMs = Date.parse(startTime);

    const statusClass = row.querySelector(EVENT_SELECTORS.status)?.getAttribute("class") ?? "";
    const mapped = mapStatus(statusClass, startMs, now);
    if (mapped === "drop") continue;
    // Once a race starts its status class says so and no longer says `user_registered`, but
    // the row still links to the player's registration: a race you are in stays yours, or
    // the portal would lose its race server (and JOIN RACE) the moment it goes live.
    const registrationHref = row.querySelector(EVENT_SELECTORS.registration)?.getAttribute("href") ?? "";
    const mine = mapped === "registered" || /user_registered/.test(statusClass) || isRegistrationPath(registrationHref);
    const status: DailyRace["status"] = mine ? "registered" : mapped;

    const badge = row.querySelector(EVENT_SELECTORS.badge)?.text.replace(/[^\d]/g, "");
    const [rowTrack, rowLayout] = splitTrack(row.querySelector(EVENT_SELECTORS.track)?.text ?? "");

    races.push({
      id: `acevo-${meta.eventId}-${raceId}`,
      series: meta.series,
      car: "",
      description: meta.description,
      carClass: meta.carClass,
      track: rowTrack || meta.track,
      trackLayout: rowTrack ? rowLayout : meta.trackLayout,
      conditions: meta.conditions,
      startTime: new Date(startMs).toISOString(),
      registrationOpens: opensBeforeMs ? new Date(startMs - opensBeforeMs).toISOString() : "",
      registrationCloses: closesBeforeMs ? new Date(startMs - closesBeforeMs).toISOString() : "",
      durationMinutes: duration,
      sessions: meta.sessions ?? null,
      splits: 0,
      registeredSplit: null,
      gridRatingMin: 0,
      gridRatingMax: 0,
      registeredCount: badge ? Number(badge) : 0,
      maxEntries: 0,
      status,
      practiceServers,
      raceServer: null,
      thumbnail: meta.thumbnail,
      acevoEventId: meta.eventId,
      acevoRaceId: raceId,
      acevoRegistrationPath: mine && registrationHref ? registrationHref : undefined,
      acevoRegisterFormPath: mine
        ? undefined
        : (row.querySelector(REGISTRATION_SELECTORS.register)?.getAttribute("data-remote-offcanvas-url") ?? undefined),
    });
  }

  // An event page always lists its races. A schedule table with race links but no rows
  // matched at all means the row markup changed (rows that were matched but filtered out
  // as finished are not stale).
  const hasRaceMarkers =
    root.querySelectorAll(EVENT_SELECTORS.rowMarker).length > 0 ||
    root.querySelectorAll(EVENT_SELECTORS.raceLink).length > 0;
  if (!rows.length && hasRaceMarkers && root.querySelector(EVENT_SELECTORS.schedule)) {
    throw new ParserStaleError("event schedule", "a schedule table with no readable race rows");
  }
  return races;
}

/**
 * Every upcoming daily race, with driver counts. Works without a session; with one, the
 * races the player is registered for say so.
 */
export async function fetchDailyRaces(session: AuthSession | null): Promise<{
  success: boolean;
  races?: DailyRace[];
  ratings?: DriverRatings | null;
  error?: string;
  expired?: boolean;
  stale?: boolean;
}> {
  const who = session?.authenticated && session.cookies ? session : ANONYMOUS;
  try {
    const { ok, html } = await fetchHtml("/daily-races", who);
    if (!ok) {
      return { success: false, error: "acevo.gg did not answer normally" };
    }
    if (who !== ANONYMOUS && !isSignedInHtml(html)) {
      return { success: false, error: new SessionExpiredError().message, expired: true };
    }

    const events = parseEventCards(html);
    const stale: { message: string | null } = { message: null };
    const failed: string[] = [];
    const pages = await Promise.all(
      events.map((meta) =>
        fetchEventPage(who, meta.eventId)
          .then((page) => parseEventRaces(page, meta))
          .catch((err) => {
            // A changed schedule is worth telling the player about; a single failed page
            // (network hiccup) only costs that event this refresh.
            if (err instanceof ParserStaleError) stale.message = stale.message ?? err.message;
            failed.push(err instanceof Error ? err.message : String(err));
            return [] as DailyRace[];
          }),
      ),
    );
    if (stale.message) return { success: false, error: stale.message, stale: true };
    // Every page failing is an outage, not a day without races: keep the cached list instead.
    if (events.length && failed.length === events.length) return { success: false, error: failed[0] };

    const races = pages.flat().sort((a, b) => a.startTime.localeCompare(b.startTime));
    if (who !== ANONYMOUS) {
      rememberRegistrations(races);
      await attachRaceServers(who, races);
    }
    return { success: true, races, ratings: who === ANONYMOUS ? null : parseDriverRatings(html) };
  } catch (err) {
    if (err instanceof ParserStaleError) {
      return { success: false, error: err.message, stale: true };
    }
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The shape of a parser health check, for `doctor --live`. Counts only; no race data.
 */
export interface ParserHealth {
  ok: boolean;
  events: number;
  races: number;
  eventId?: string;
  error?: string;
  warning?: string;
  stale?: boolean;
}

/**
 * Check the selectors against page HTML without touching the network. The daily page is
 * enough to catch card markup changes; pass an event page to check the schedule rows.
 */
export function checkParserHtml(dailyHtml: string, eventHtml?: string): ParserHealth {
  try {
    const events = parseEventCards(dailyHtml);
    if (!events.length) return { ok: true, events: 0, races: 0 };
    const first = events[0];
    const races = eventHtml === undefined ? 0 : parseEventRaces(eventHtml, first).length;
    return { ok: true, events: events.length, races, eventId: first.eventId };
  } catch (err) {
    return {
      ok: false,
      events: 0,
      races: 0,
      stale: err instanceof ParserStaleError,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * The same check against the real public pages, for `doctor --live`. Anonymous only: no
 * cookies, no account, two GETs. This is the one doctor path that talks to acevo.gg.
 */
export async function checkParserLive(): Promise<ParserHealth> {
  try {
    const daily = await fetchHtml("/daily-races", ANONYMOUS);
    if (!daily.ok) {
      return { ok: false, events: 0, races: 0, error: "acevo.gg did not answer /daily-races normally" };
    }
    const parsed = checkParserHtml(daily.html);
    if (!parsed.ok || parsed.events === 0) return parsed;

    const event = await fetchHtml(`/events/${parsed.eventId}`, ANONYMOUS);
    if (!event.ok) {
      return { ...parsed, warning: `event ${parsed.eventId} did not answer normally; card markup is OK` };
    }
    return checkParserHtml(daily.html, event.html);
  } catch (err) {
    return {
      ok: false,
      events: 0,
      races: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Your races' server details: the next few hours of registrations only. */
async function attachRaceServers(session: AuthSession, races: DailyRace[], now = Date.now()): Promise<void> {
  const mine = races.filter(
    (r) =>
      r.acevoRegistrationPath &&
      Date.parse(r.startTime) - now < 6 * 3_600_000 &&
      Date.parse(r.startTime) + Math.max(r.durationMinutes, 30) * 60_000 > now,
  );
  await Promise.all(
    mine.map(async (race) => {
      try {
        const info = await fetchRaceServer(session, race.acevoRegistrationPath!);
        race.raceServer = info.server;
        if (info.opensAt) race.raceServerOpensAt = info.opensAt;
      } catch {
        // keep the race; its server shows on the next refresh
      }
    }),
  );
}

// ------------------------------------------------------------------ results
//
// /drivers/me/results (signed in) is the player's own history: one table row per race
// and class, 20 rows a page, with "next" pagination. Each row links to the race's public
// classification (/events/:event/results?filter_class_id=:class&race_id=:race), and the
// event's /standings page has the season table. All three are read-only.

function digits(text: string | undefined): number | null {
  const clean = cleanText(text).replace(/,/g, "");
  return /^\d+$/.test(clean) ? Number(clean) : null;
}

function positionNumber(text: string | undefined): number {
  return Number(cleanText(text).match(/\d+/)?.[0] ?? 0);
}

function nextPageOf(root: ReturnType<typeof parse>): number | null {
  const link = root.querySelector(HISTORY_SELECTORS.next);
  if (!link) return null;
  try {
    const page = new URL(link.getAttribute("href") ?? "", ACEVO_BASE).searchParams.get("page");
    const number = Number(page);
    return Number.isFinite(number) && number > 0 ? number : null;
  } catch {
    return null;
  }
}

/** Read one page of the player's finished races. */
export function parseDriverResults(html: string): Omit<RaceResultPage, "page"> {
  const root = parse(html);
  const results: RaceResult[] = [];

  for (const row of root.querySelectorAll(`${HISTORY_SELECTORS.table} tbody tr`)) {
    const date = row.querySelector(HISTORY_SELECTORS.date)?.getAttribute("datetime") ?? "";
    const roundLink = row.querySelector(HISTORY_SELECTORS.round);
    const seriesLink = row.querySelector(HISTORY_SELECTORS.series);
    const resultsPath = roundLink?.getAttribute("href") ?? "";
    const round = cleanText(roundLink?.text);
    const series = cleanText(seriesLink?.text);
    if (!round && !series) continue;

    const positionText = cleanText(row.querySelector(HISTORY_SELECTORS.position)?.text);
    const position = positionNumber(positionText);
    let eventId: string | undefined;
    let raceId: string | undefined;
    let classId: string | undefined;
    try {
      const url = new URL(resultsPath, ACEVO_BASE);
      eventId = url.pathname.match(/^\/events\/(\d+)/)?.[1];
      raceId = url.searchParams.get("race_id") ?? undefined;
      classId = url.searchParams.get("filter_class_id") ?? undefined;
    } catch {
      // keep the row with whatever the links gave us
    }
    if (!eventId) {
      eventId = seriesLink?.getAttribute("href")?.match(/^\/events\/(\d+)/)?.[1];
    }

    const id =
      eventId && raceId && classId
        ? `${eventId}:${raceId}:${classId}`
        : `${eventId ?? "result"}:${date}:${results.length}`;

    results.push({
      id,
      position,
      positionText: positionText || (position ? `${position}` : ""),
      date,
      round,
      series,
      eventId,
      raceId,
      classId,
      resultsPath: resultsPath || undefined,
      externalUrl: row.querySelector(HISTORY_SELECTORS.external)?.getAttribute("href") ?? undefined,
    });
  }

  return { results, nextPage: nextPageOf(root) };
}

/** One field from the race page's "Session Details" sidebar (Track, Class, ...). */
function sidebarValue(root: ReturnType<typeof parse>, label: string): string {
  for (const dt of root.querySelectorAll(CLASSIFICATION_SELECTORS.info)) {
    if (dt.querySelector(CLASSIFICATION_SELECTORS.metric)?.getAttribute("title") === label) {
      return cleanText(dt.nextElementSibling?.text);
    }
  }
  return "";
}

function firstNumericSpan(root: ReturnType<typeof parse>): number | null {
  for (const span of root.querySelectorAll(CLASSIFICATION_SELECTORS.rating)) {
    const value = digits(span.text);
    if (value !== null) return value;
  }
  return null;
}

/** The full classification of one finished race. */
export function parseRaceClassification(
  html: string,
  ids: { eventId?: string; raceId?: string; classId?: string } = {},
): RaceClassification {
  const root = parse(html);
  const table = root.querySelector(CLASSIFICATION_SELECTORS.table);
  const rows: RaceClassificationRow[] = [];
  if (!table) throw new ParserStaleError("race classification", "results table not found");

  if (table) {
    for (const row of table.querySelectorAll(CLASSIFICATION_SELECTORS.bodyRow)) {
      const cells = row.querySelectorAll(CLASSIFICATION_SELECTORS.cell);
      const driverLink = row.querySelector(CLASSIFICATION_SELECTORS.driver);
      const driver = cleanText(driverLink?.text);
      if (!driver || cells.length < 4) continue;

      const positionText = cleanText(cells[0].text);
      const driverId = driverLink?.getAttribute("href")?.match(/\/daily-stats\/drivers\/(\d+)/)?.[1];
      const vehicle =
        row.querySelector(CLASSIFICATION_SELECTORS.vehicle)?.getAttribute("title") ?? (cleanText(cells[3]?.text) || "");

      // Points sit before a trailing empty cell; the columns before them hold deltas
      // (+22, +1.26) that must not be mistaken for points.
      let points: number | undefined;
      for (let i = cells.length - 1; i >= 0; i--) {
        const value = digits(cells[i].text);
        if (value !== null) {
          points = value;
          break;
        }
      }

      rows.push({
        position: positionNumber(positionText),
        positionText,
        driver,
        driverId,
        vehicle,
        laps: digits(cells[4]?.text) ?? 0,
        bestLap: cleanText(cells[5]?.querySelector(CLASSIFICATION_SELECTORS.lapCode)?.text),
        raceTime: cleanText(cells[6]?.querySelector(CLASSIFICATION_SELECTORS.lapCode)?.text),
        gridRating: firstNumericSpan(row) ?? undefined,
        safetyRating:
          cleanText(row.querySelector(CLASSIFICATION_SELECTORS.safety)?.text).replace(/^SR\s*/i, "") || undefined,
        cleanVotes: digits(cleanText(row.querySelector(CLASSIFICATION_SELECTORS.cleanVotes)?.text)) ?? undefined,
        crashyVotes: digits(cleanText(row.querySelector(CLASSIFICATION_SELECTORS.crashyVotes)?.text)) ?? undefined,
        points,
      });
    }
  }

  return {
    eventId: ids.eventId ?? "",
    raceId: ids.raceId ?? "",
    classId: ids.classId ?? "",
    series: cleanText(root.querySelector(CLASSIFICATION_SELECTORS.title)?.text),
    track: sidebarValue(root, "Track"),
    carClass: sidebarValue(root, "Class"),
    rows,
  };
}

/** The season standings for one event and class. */
export function parseSeriesStandings(
  html: string,
  ids: { eventId?: string; classId?: string; page?: number } = {},
): SeriesStandings {
  const root = parse(html);
  const table = root.querySelector(STANDINGS_SELECTORS.table);
  if (!table) throw new ParserStaleError("series standings", "standings table not found");
  const rounds = table
    ? table
        .querySelectorAll(STANDINGS_SELECTORS.header)
        .map((cell) => cleanText(cell.text))
        .filter((label) => /^R\d+$/i.test(label))
    : [];
  const rows: StandingsRow[] = [];

  if (table) {
    for (const row of table.querySelectorAll(STANDINGS_SELECTORS.bodyRow)) {
      const cells = row.querySelectorAll(STANDINGS_SELECTORS.cell);
      const driverLink = row.querySelector(STANDINGS_SELECTORS.driver);
      const driver = cleanText(driverLink?.text);
      if (!driver || cells.length < 3) continue;

      const roundCells = cells.filter((cell) => cell.querySelector(STANDINGS_SELECTORS.roundCell));
      const roundCount = Math.min(rounds.length || roundCells.length, roundCells.length);
      const roundsOfRow = roundCells.slice(0, roundCount).map((cell) => ({
        position: digits(cleanText(cell.querySelector(STANDINGS_SELECTORS.roundCell)?.text)),
        points: digits(cleanText(cell.querySelector(STANDINGS_SELECTORS.roundPoints)?.text)),
      }));

      rows.push({
        position: positionNumber(cells[0].text),
        driver,
        driverId: driverLink?.getAttribute("href")?.match(/\/daily-stats\/drivers\/(\d+)/)?.[1],
        gridRating:
          digits(cleanText(row.querySelector(STANDINGS_SELECTORS.gridRating)?.text)) ??
          firstNumericSpan(row) ??
          undefined,
        safetyRating:
          cleanText(row.querySelector(STANDINGS_SELECTORS.safety)?.text).replace(/^SR\s*/i, "") || undefined,
        rounds: roundsOfRow,
        points: digits(cleanText(cells[cells.length - 1]?.text)) ?? 0,
      });
    }
  }

  return {
    eventId: ids.eventId ?? "",
    classId: ids.classId ?? "",
    series: cleanText(root.querySelector(STANDINGS_SELECTORS.title)?.text),
    rounds,
    rows,
    page: ids.page ?? 1,
    nextPage: nextPageOf(root),
  };
}

/** Fetch one page of the signed-in player's history. */
export async function fetchMyResults(
  session: AuthSession,
  page = 1,
): Promise<{ data?: Omit<RaceResultPage, "page">; error?: string; expired?: boolean }> {
  try {
    const path = page > 1 ? `/drivers/me/results?page=${page}` : "/drivers/me/results";
    const res = await fetchHtml(path, session);
    if (!res.ok) return { error: `acevo.gg answered ${res.url} with an error` };
    if (!isSignedInHtml(res.html)) {
      return { error: "Your acevo.gg sign-in has expired. Sign in again.", expired: true };
    }
    return { data: parseDriverResults(res.html) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Fetch a finished race's classification (public). */
export async function fetchRaceClassification(
  session: AuthSession,
  ids: { eventId: string; raceId: string; classId: string },
): Promise<{ data?: RaceClassification; error?: string }> {
  try {
    const query = `filter_class_id=${encodeURIComponent(ids.classId)}&race_id=${encodeURIComponent(ids.raceId)}`;
    const res = await fetchHtml(`/events/${ids.eventId}/results?${query}`, session);
    if (!res.ok) return { error: `acevo.gg answered ${res.url} with an error` };
    return { data: parseRaceClassification(res.html, ids) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Fetch a season standings page (public). */
export async function fetchSeriesStandings(
  session: AuthSession,
  ids: { eventId: string; classId: string },
  page = 1,
): Promise<{ data?: SeriesStandings; error?: string }> {
  try {
    const query = `filter_class_id=${encodeURIComponent(ids.classId)}${page > 1 ? `&page=${page}` : ""}`;
    const res = await fetchHtml(`/events/${ids.eventId}/standings?${query}`, session);
    if (!res.ok) return { error: `acevo.gg answered ${res.url} with an error` };
    return { data: parseSeriesStandings(res.html, { ...ids, page }) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export interface CarOption {
  id: string;
  name: string;
}

export interface RegistrationFormDetails {
  fields: Record<string, string>;
  cars: CarOption[];
  selectedCarId: string;
}

export function extractRegisterFormDetails(html: string): RegistrationFormDetails | null {
  const root = parse(html);
  const form = root.querySelector(FORM_SELECTORS.form);
  if (!form) return null;

  const fields: Record<string, string> = {};
  const cars: CarOption[] = [];
  let selectedCarId = "";

  const inputs = form.querySelectorAll(FORM_SELECTORS.input);
  for (const input of inputs) {
    const name = input.getAttribute("name");
    if (!name) continue;
    const type = input.getAttribute("type")?.toLowerCase();
    if (type === "checkbox" || type === "radio") {
      if (input.getAttribute("checked") !== undefined) {
        fields[name] = input.getAttribute("value") ?? "on";
      }
      continue;
    }
    if (type === "submit") continue;
    fields[name] = input.getAttribute("value") ?? "";
  }

  const selects = form.querySelectorAll(FORM_SELECTORS.select);
  for (const select of selects) {
    const name = select.getAttribute("name");
    if (!name) continue;

    if (name === "user_championship[car_id]") {
      for (const option of select.querySelectorAll(FORM_SELECTORS.option)) {
        const value = option.getAttribute("value");
        if (!value) continue;
        cars.push({ id: value, name: option.text.trim() });
        if (option.getAttribute("selected") !== undefined) {
          selectedCarId = value;
        }
      }
      if (!selectedCarId && cars.length > 0) {
        selectedCarId = cars[0].id;
      }
    }

    const selected = select.querySelector(FORM_SELECTORS.selectedOption);
    fields[name] =
      selected?.getAttribute("value") ?? select.querySelector(FORM_SELECTORS.option)?.getAttribute("value") ?? "";
  }

  if (root.querySelector(FORM_SELECTORS.disclaimer)) {
    fields.behavioral_disclaimer = "true";
  }

  return { fields, cars, selectedCarId };
}

/** Fetch one registration offcanvas form (the car list) without reading the event page first. */
export async function fetchRegisterForm(
  session: AuthSession,
  path: string,
): Promise<{ data?: RegistrationFormDetails; error?: string }> {
  try {
    const res = await fetchHtml(path, session, { "X-Requested-With": "XMLHttpRequest" });
    if (!res.ok) return { error: `acevo.gg answered ${path} with an error` };
    if (!isSignedInHtml(res.html)) return { error: new SessionExpiredError().message };
    const data = extractRegisterFormDetails(res.html);
    return data ? { data } : { error: "Registration is not open for this race." };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** acevo.gg's confirmation modal carries the withdraw link, or nothing when it is closed. */
export function parseWithdrawUrl(html: string): string | null {
  const link = parse(html).querySelector(REGISTRATION_SELECTORS.withdraw);
  return link?.getAttribute("href")?.trim() || null;
}

export async function discoverRaceEndpoints(
  session: AuthSession,
  eventId: string,
  raceId: string,
): Promise<{
  registerFormUrl?: string;
  registerUrl?: string;
  userChampionshipUrl?: string;
  withdrawUrl?: string;
  registered?: boolean;
  formDetails?: RegistrationFormDetails;
  error?: string;
}> {
  if (!session.authenticated || !session.cookies) {
    return { error: "Not authenticated" };
  }

  try {
    const html = await fetchEventPage(session, eventId);
    if (!isSignedInHtml(html)) {
      return { error: new SessionExpiredError().message };
    }
    const root = parse(html);

    const row = root.querySelector(REGISTRATION_SELECTORS.raceRow(raceId));
    if (!row) return { error: "Race row not found" };

    const statusEl = row.querySelector(REGISTRATION_SELECTORS.status);
    const statusClass = statusEl?.getAttribute("class") ?? "";
    const registered = statusClass.includes("user_registered");

    let registerFormUrl: string | undefined;
    let userChampionshipUrl: string | undefined;

    if (registered) {
      const infoLink = row.querySelector(REGISTRATION_SELECTORS.info);
      userChampionshipUrl = infoLink?.getAttribute("href") ?? undefined;
    } else {
      const registerLink = row.querySelector(REGISTRATION_SELECTORS.register);
      registerFormUrl = registerLink?.getAttribute("data-remote-offcanvas-url") ?? undefined;
    }

    let withdrawUrl: string | undefined;
    if (userChampionshipUrl) {
      const modalHtml = await fetchHtml(`${userChampionshipUrl}/confirm_withdrawal`, session, {
        "X-Requested-With": "XMLHttpRequest",
      });
      // A sign-in that expired mid-session returns the login page with a 200.
      if (!isSignedInHtml(modalHtml.html)) {
        return { error: new SessionExpiredError().message };
      }
      withdrawUrl = parseWithdrawUrl(modalHtml.html) ?? undefined;
    }

    let formDetails: RegistrationFormDetails | undefined;
    if (registerFormUrl) {
      const formRes = await fetchRegisterForm(session, registerFormUrl);
      formDetails = formRes.data;
    }

    return {
      registerFormUrl,
      registerUrl: "/user_championships",
      userChampionshipUrl,
      withdrawUrl,
      registered,
      formDetails,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function postForm(
  session: AuthSession,
  path: string,
  fields: Record<string, string>,
  referer?: string,
): Promise<{ success: boolean; error?: string; status?: number; location?: string | null }> {
  const headers = getHeaders(session);
  headers["Content-Type"] = "application/x-www-form-urlencoded";
  headers.Referer = referer ?? `${ACEVO_BASE}${path}`;

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    params.append(key, value);
  }

  const res = await fetch(acevoUrl(path), {
    method: "POST",
    headers,
    body: params.toString(),
    redirect: "manual",
  });

  return {
    success: res.status >= 200 && res.status < 400,
    status: res.status,
    location: res.headers.get("location"),
  };
}

async function deleteResource(
  session: AuthSession,
  path: string,
  referer?: string,
): Promise<{ success: boolean; error?: string; status?: number }> {
  const getRes = await fetchHtml(path, session);
  const token = extractCsrfToken(getRes.html);
  if (!token) return { success: false, error: "Could not extract CSRF token" };

  const headers = getHeaders(session);
  headers["Content-Type"] = "application/x-www-form-urlencoded";
  headers.Referer = referer ?? `${ACEVO_BASE}${path}`;

  const res = await fetch(acevoUrl(path), {
    method: "POST",
    headers,
    body: new URLSearchParams({ _method: "delete", authenticity_token: token }).toString(),
    redirect: "manual",
  });

  return {
    success: res.status >= 200 && res.status < 400,
    status: res.status,
  };
}

export async function registerForRace(
  session: AuthSession,
  eventId: string,
  raceId: string,
  carId?: string,
): Promise<{ success: boolean; error?: string }> {
  const discovery = await discoverRaceEndpoints(session, eventId, raceId);
  if (discovery.error) return { success: false, error: discovery.error };
  if (discovery.registered) return { success: false, error: "Already registered" };
  if (!discovery.registerUrl || !discovery.formDetails) {
    return { success: false, error: "No registration form found" };
  }

  const fields = { ...discovery.formDetails.fields };
  if (carId) {
    fields["user_championship[car_id]"] = carId;
  }

  const result = await postForm(session, discovery.registerUrl, fields, `${ACEVO_BASE}${discovery.registerFormUrl}`);

  invalidateEventPages(eventId);

  if (result.status === 302 && result.location?.includes("/user_championships/new")) {
    return { success: false, error: "Registration failed (form validation or already registered)" };
  }

  return { success: result.success, error: result.error };
}

export async function withdrawFromRace(
  session: AuthSession,
  eventId: string,
  raceId: string,
): Promise<{ success: boolean; error?: string }> {
  let discovery = await discoverRaceEndpoints(session, eventId, raceId);
  if (discovery.error) return { success: false, error: discovery.error };
  if (!discovery.registered) return { success: false, error: "Not registered" };
  // acevo.gg can take a moment after registering before its confirmation dialog offers
  // the withdraw action. Two short retries avoid a confusing failure for that race.
  for (const delay of [700, 1500]) {
    if (discovery.withdrawUrl) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    discovery = await discoverRaceEndpoints(session, eventId, raceId);
    if (discovery.error) return { success: false, error: discovery.error };
    if (!discovery.registered) return { success: true };
  }
  if (!discovery.withdrawUrl) {
    return {
      success: false,
      error:
        "acevo.gg has not enabled withdrawal for this race yet. Try again in a moment; " +
        "if the race has started or the grid is locked, withdrawal is closed.",
    };
  }

  const result = await deleteResource(session, discovery.withdrawUrl, `${ACEVO_BASE}${discovery.userChampionshipUrl}`);
  invalidateEventPages(eventId);

  return { success: result.success, error: result.error };
}
