import { parse } from "node-html-parser";
import type {
  DailyRace,
  AuthSession,
  GameServer,
  RaceResult,
  RaceResultPage,
  RaceClassification,
  RaceClassificationRow,
  SeriesStandings,
  StandingsRow,
} from "./types.ts";
import { fetchWithRetry } from "./http.ts";

const ACEVO_BASE = "https://acevo.gg";

/** No session: what anybody sees on acevo.gg. */
export const ANONYMOUS: AuthSession = { authenticated: false };

function getHeaders(session: AuthSession): Record<string, string> {
  const headers: Record<string, string> = {
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };
  if (session.cookies) {
    headers.Cookie = session.cookies;
  }
  return headers;
}

async function fetchHtml(
  path: string,
  session: AuthSession,
  extraHeaders?: Record<string, string>
): Promise<{ ok: boolean; html: string; url: string; headers: Headers }> {
  const url = `${ACEVO_BASE}${path}`;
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
        "The portal probably needs an update: copy diagnostics from the footer and open an issue."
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

/** Forget cached event pages after a change (register/withdraw) or a new sign-in. */
export function invalidateEventPages(eventId?: string): void {
  if (!eventId) {
    eventPageCache.clear();
    return;
  }
  eventPageCache.delete(`user:${eventId}`);
  eventPageCache.delete(`anon:${eventId}`);
}

/** Check cookies against acevo.gg before keeping them. */
export async function checkSession(
  cookies: string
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
}

function splitTrack(text: string): [string, string] {
  const clean = text.replace(/\s+/g, " ").trim();
  const at = clean.lastIndexOf(" - ");
  return at > 0 ? [clean.slice(0, at), clean.slice(at + 3)] : [clean, ""];
}

function cardField(card: ReturnType<typeof parse>, label: string): string {
  for (const dt of card.querySelectorAll("dt")) {
    if (dt.text.trim().toLowerCase() === label.toLowerCase()) {
      return (dt.nextElementSibling?.text ?? "").replace(/\s+/g, " ").trim();
    }
  }
  return "";
}

export function parseEventCards(html: string): EventMeta[] {
  const root = parse(html);
  const cards = root.querySelectorAll(".event-card");
  const events: EventMeta[] = [];
  for (const card of cards) {
    const link = card.querySelector("h3.display-200 a") || card.querySelector("a[href^='/events/']");
    const eventId = link?.getAttribute("href")?.match(/\/events\/(\d+)/)?.[1] ?? "";
    if (!eventId || events.some((e) => e.eventId === eventId)) continue;

    const [track, trackLayout] = splitTrack(cardField(card, "Track"));
    const style = card.querySelector(".card-image-expanded")?.getAttribute("style") ?? "";
    const picture = style.match(/url\('([^']+)'\)/)?.[1] ?? card.querySelector(".championship-logo img")?.getAttribute("src") ?? "";
    const notes = card.querySelector(".event-notes");
    notes?.querySelectorAll(".sr-only, .visually-hidden").forEach((el) => el.remove());

    events.push({
      eventId,
      series: link?.text.replace(/\s+/g, " ").trim() ?? "",
      description: notes?.text.replace(/\s+/g, " ").trim() ?? "",
      carClass: cardField(card, "Class"),
      track,
      trackLayout,
      conditions: cardField(card, "Conditions"),
      thumbnail: picture,
    });
  }

  // No cards is fine on a quiet day, but event links without cards means the card markup
  // changed and an empty list would hide the races.
  if (!events.length && root.querySelectorAll("a[href^='/events/']").length > 0) {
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
  for (const button of root.querySelectorAll(".copy-to-clipboard[data-value]")) {
    const join = button.getAttribute("data-value")?.trim() ?? "";
    if (!JOIN_RE.test(join) || servers.some((s) => s.join === join)) continue;
    if (/seasons-split-\d+-server-details/.test(button.getAttribute("class") ?? "")) continue; // a race server
    // Event page: <div><dl>Lobby Name / Password</dl><button/></div>.
    // Registration page: <li><span>name</span><button/></li>.
    const box = button.parentNode;
    const name =
      cleanText(box?.querySelector("dl .ff-code")?.text) ||
      cleanText(box?.querySelector("span")?.text) ||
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
  const details = root.querySelector("[class*='-server-details']");
  const join = details?.getAttribute("data-value")?.trim() ?? "";
  const field = (suffix: string) => {
    const el = root.querySelector(`span[class*='-server-${suffix}']`);
    return el && !el.querySelector("[data-unit]") ? cleanText(el.text) : "";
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
  const seconds = Number(root.querySelector("[data-countdown-target]")?.getAttribute("data-countdown-target"));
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

export function parseEventRaces(html: string, meta: EventMeta, now = Date.now()): DailyRace[] {
  const root = parse(html);
  const practiceServers = parsePracticeServers(html);
  const duration = Number(html.match(/(\d+)\s*min\+?\s*to complete/i)?.[1] ?? 0);
  const window = html.match(/opens\s+(\d+)\s+hours?\s+and\s+closes\s+(\d+)\s+(second|minute)s?\s+before/i);
  const opensBeforeMs = window ? Number(window[1]) * 3_600_000 : 0;
  const closesBeforeMs = window ? Number(window[2]) * (window[3].toLowerCase() === "minute" ? 60_000 : 1_000) : 0;

  const races: DailyRace[] = [];
  const rows = root.querySelectorAll("tr[id^='race']");
  for (const row of rows) {
    const raceId = row.getAttribute("id")?.match(/race(\d+)/)?.[1];
    const startTime = row.querySelector("time")?.getAttribute("datetime");
    if (!raceId || !startTime) continue;
    const startMs = Date.parse(startTime);

    const statusClass = row.querySelector(".race-status")?.getAttribute("class") ?? "";
    const status = mapStatus(statusClass, startMs, now);
    if (status === "drop") continue;

    const badge = row.querySelector(".registrations-badge")?.text.replace(/[^\d]/g, "");
    const [rowTrack, rowLayout] = splitTrack(row.querySelector(".track-name")?.text ?? "");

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
      acevoRegistrationPath:
        status === "registered" || /user_registered/.test(statusClass)
          ? row.querySelector("a[href^='/user_championships/']")?.getAttribute("href") ?? undefined
          : undefined,
    });
  }

  // An event page always lists its races. A schedule table with race links but no rows
  // matched at all means the row markup changed (rows that were matched but filtered out
  // as finished are not stale).
  const hasRaceMarkers =
    root.querySelectorAll("[id^='race']").length > 0 ||
    root.querySelectorAll("a[href*='race_id=']").length > 0;
  if (!rows.length && hasRaceMarkers && root.querySelector(".event-schedule-table")) {
    throw new ParserStaleError("event schedule", "a schedule table with no readable race rows");
  }
  return races;
}

/**
 * Every upcoming daily race, with driver counts. Works without a session; with one, the
 * races the player is registered for say so.
 */
export async function fetchDailyRaces(
  session: AuthSession | null
): Promise<{ success: boolean; races?: DailyRace[]; error?: string; expired?: boolean; stale?: boolean }> {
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
    const pages = await Promise.all(
      events.map((meta) =>
        fetchEventPage(who, meta.eventId)
          .then((page) => parseEventRaces(page, meta))
          .catch((err) => {
            // A changed schedule is worth telling the player about; a single failed page
            // (network hiccup) only costs that event this refresh.
            if (err instanceof ParserStaleError) stale.message = stale.message ?? err.message;
            return [] as DailyRace[];
          })
      )
    );
    if (stale.message) return { success: false, error: stale.message, stale: true };

    const races = pages.flat().sort((a, b) => a.startTime.localeCompare(b.startTime));
    if (who !== ANONYMOUS) await attachRaceServers(who, races);
    return { success: true, races };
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
      Date.parse(r.startTime) + Math.max(r.durationMinutes, 30) * 60_000 > now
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
    })
  );
}

// ------------------------------------------------------------------ results
//
// /drivers/me/results (signed in) is the player's own history: one table row per race
// and class, 20 rows a page, with "next" pagination. Each row links to the race's public
// classification (/events/:event/results?filter_class_id=:class&race_id=:race), and the
// event's /standings page has the season table. All three are read-only.

const RESULTS_TABLE = "table.admin-results-table";
const CLASSIFICATION_TABLE = "table.table-results";

function digits(text: string | undefined): number | null {
  const clean = cleanText(text).replace(/,/g, "");
  return /^\d+$/.test(clean) ? Number(clean) : null;
}

function positionNumber(text: string | undefined): number {
  return Number(cleanText(text).match(/\d+/)?.[0] ?? 0);
}

function nextPageOf(root: ReturnType<typeof parse>): number | null {
  const link = root.querySelector("a.page-link[rel='next']");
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

  for (const row of root.querySelectorAll(`${RESULTS_TABLE} tbody tr`)) {
    const date = row.querySelector("time[datetime]")?.getAttribute("datetime") ?? "";
    const roundLink = row.querySelector(".round-name a");
    const seriesLink = row.querySelector(".event-name a");
    const resultsPath = roundLink?.getAttribute("href") ?? "";
    const round = cleanText(roundLink?.text);
    const series = cleanText(seriesLink?.text);
    if (!round && !series) continue;

    const positionText = cleanText(row.querySelector(".badge-overlay")?.text);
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
      externalUrl: row.querySelector("a[href*='thesimgrid.com']")?.getAttribute("href") ?? undefined,
    });
  }

  return { results, nextPage: nextPageOf(root) };
}

/** One field from the race page's "Session Details" sidebar (Track, Class, ...). */
function sidebarValue(root: ReturnType<typeof parse>, label: string): string {
  for (const dt of root.querySelectorAll("dl.info-block dt")) {
    if (dt.querySelector("i[title]")?.getAttribute("title") === label) {
      return cleanText(dt.nextElementSibling?.text);
    }
  }
  return "";
}

function firstNumericSpan(root: ReturnType<typeof parse>): number | null {
  for (const span of root.querySelectorAll("span.fw-bold")) {
    const value = digits(span.text);
    if (value !== null) return value;
  }
  return null;
}

/** The full classification of one finished race. */
export function parseRaceClassification(
  html: string,
  ids: { eventId?: string; raceId?: string; classId?: string } = {}
): RaceClassification {
  const root = parse(html);
  const table = root.querySelector(CLASSIFICATION_TABLE);
  const rows: RaceClassificationRow[] = [];
  if (!table) throw new ParserStaleError("race classification", "results table not found");

  if (table) {
    for (const row of table.querySelectorAll("tbody tr")) {
      const cells = row.querySelectorAll("td");
      const driverLink = row.querySelector("a.entrant-name");
      const driver = cleanText(driverLink?.text);
      if (!driver || cells.length < 4) continue;

      const positionText = cleanText(cells[0].text);
      const driverId = driverLink?.getAttribute("href")?.match(/\/daily-stats\/drivers\/(\d+)/)?.[1];
      const vehicle =
        row.querySelector("small span[title]")?.getAttribute("title") ??
        (cleanText(cells[3]?.text) || "");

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
        bestLap: cleanText(cells[5]?.querySelector("code")?.text),
        raceTime: cleanText(cells[6]?.querySelector("code")?.text),
        gridRating: firstNumericSpan(row) ?? undefined,
        safetyRating: cleanText(row.querySelector("span[title='Safety Rating']")?.text).replace(/^SR\s*/i, "") || undefined,
        cleanVotes: digits(cleanText(row.querySelector(".vote-counts .clean")?.text)) ?? undefined,
        crashyVotes: digits(cleanText(row.querySelector(".vote-counts .crashy")?.text)) ?? undefined,
        points,
      });
    }
  }

  return {
    eventId: ids.eventId ?? "",
    raceId: ids.raceId ?? "",
    classId: ids.classId ?? "",
    series: cleanText(root.querySelector("h1")?.text),
    track: sidebarValue(root, "Track"),
    carClass: sidebarValue(root, "Class"),
    rows,
  };
}

/** The season standings for one event and class. */
export function parseSeriesStandings(
  html: string,
  ids: { eventId?: string; classId?: string; page?: number } = {}
): SeriesStandings {
  const root = parse(html);
  const table = root.querySelector(CLASSIFICATION_TABLE);
  if (!table) throw new ParserStaleError("series standings", "standings table not found");
  const rounds = table
    ? table
        .querySelectorAll("thead th, thead td")
        .map((cell) => cleanText(cell.text))
        .filter((label) => /^R\d+$/i.test(label))
    : [];
  const rows: StandingsRow[] = [];

  if (table) {
    for (const row of table.querySelectorAll("tbody tr")) {
      const cells = row.querySelectorAll("td");
      const driverLink = row.querySelector("a.entrant-name");
      const driver = cleanText(driverLink?.text);
      if (!driver || cells.length < 3) continue;

      const roundCells = cells.filter((cell) => cell.querySelector(".show_positions"));
      const roundCount = Math.min(rounds.length || roundCells.length, roundCells.length);
      const roundsOfRow = roundCells.slice(0, roundCount).map((cell) => ({
        position: digits(cleanText(cell.querySelector(".show_positions")?.text)),
        points: digits(cleanText(cell.querySelector(".show_points")?.text)),
      }));

      rows.push({
        position: positionNumber(cells[0].text),
        driver,
        driverId: driverLink?.getAttribute("href")?.match(/\/daily-stats\/drivers\/(\d+)/)?.[1],
        gridRating: digits(cleanText(row.querySelector("span[title^='Grid Rating']")?.text)) ?? firstNumericSpan(row) ?? undefined,
        safetyRating: cleanText(row.querySelector("span[title='Safety Rating']")?.text).replace(/^SR\s*/i, "") || undefined,
        rounds: roundsOfRow,
        points: digits(cleanText(cells[cells.length - 1]?.text)) ?? 0,
      });
    }
  }

  return {
    eventId: ids.eventId ?? "",
    classId: ids.classId ?? "",
    series: cleanText(root.querySelector("h1")?.text),
    rounds,
    rows,
    page: ids.page ?? 1,
    nextPage: nextPageOf(root),
  };
}

/** Fetch one page of the signed-in player's history. */
export async function fetchMyResults(
  session: AuthSession,
  page = 1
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
  ids: { eventId: string; raceId: string; classId: string }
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
  page = 1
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
  const form = root.querySelector("form[action='/user_championships']");
  if (!form) return null;

  const fields: Record<string, string> = {};
  const cars: CarOption[] = [];
  let selectedCarId = "";

  const inputs = form.querySelectorAll("input");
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

  const selects = form.querySelectorAll("select");
  for (const select of selects) {
    const name = select.getAttribute("name");
    if (!name) continue;

    if (name === "user_championship[car_id]") {
      for (const option of select.querySelectorAll("option")) {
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

    const selected = select.querySelector("option[selected]");
    fields[name] = selected?.getAttribute("value") ?? select.querySelector("option")?.getAttribute("value") ?? "";
  }

  if (root.querySelector("input#behavioral_disclaimer")) {
    fields.behavioral_disclaimer = "true";
  }

  return { fields, cars, selectedCarId };
}

export async function discoverRaceEndpoints(
  session: AuthSession,
  eventId: string,
  raceId: string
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
    const root = parse(html);

    const row = root.querySelector(`#race${raceId}`);
    if (!row) return { error: "Race row not found" };

    const statusEl = row.querySelector(".race-status");
    const statusClass = statusEl?.getAttribute("class") ?? "";
    const registered = statusClass.includes("user_registered");

    let registerFormUrl: string | undefined;
    let userChampionshipUrl: string | undefined;

    if (registered) {
      const infoLink = row.querySelector("a.btn[href*='/user_championships/']");
      userChampionshipUrl = infoLink?.getAttribute("href") ?? undefined;
    } else {
      const registerLink = row.querySelector("a[data-remote-offcanvas-url*='/user_championships/new']");
      registerFormUrl = registerLink?.getAttribute("data-remote-offcanvas-url") ?? undefined;
    }

    let withdrawUrl: string | undefined;
    if (userChampionshipUrl) {
      const modalHtml = await fetchHtml(`${userChampionshipUrl}/confirm_withdrawal`, session, {
        "X-Requested-With": "XMLHttpRequest",
      });
      const modalRoot = parse(modalHtml.html);
      const withdrawLink = modalRoot.querySelector("a[data-method='delete']");
      withdrawUrl = withdrawLink?.getAttribute("href") ?? undefined;
    }

    let formDetails: RegistrationFormDetails | undefined;
    if (registerFormUrl) {
      const formRes = await fetchHtml(registerFormUrl, session, {
        "X-Requested-With": "XMLHttpRequest",
      });
      formDetails = extractRegisterFormDetails(formRes.html) ?? undefined;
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
  referer?: string
): Promise<{ success: boolean; error?: string; status?: number; location?: string | null }> {
  const headers = getHeaders(session);
  headers["Content-Type"] = "application/x-www-form-urlencoded";
  headers.Referer = referer ?? `${ACEVO_BASE}${path}`;

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    params.append(key, value);
  }

  const res = await fetch(`${ACEVO_BASE}${path}`, {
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
  referer?: string
): Promise<{ success: boolean; error?: string; status?: number }> {
  const getRes = await fetchHtml(path, session);
  const token = extractCsrfToken(getRes.html);
  if (!token) return { success: false, error: "Could not extract CSRF token" };

  const headers = getHeaders(session);
  headers["Content-Type"] = "application/x-www-form-urlencoded";
  headers.Referer = referer ?? `${ACEVO_BASE}${path}`;

  const res = await fetch(`${ACEVO_BASE}${path}`, {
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
  carId?: string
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
  raceId: string
): Promise<{ success: boolean; error?: string }> {
  const discovery = await discoverRaceEndpoints(session, eventId, raceId);
  if (discovery.error) return { success: false, error: discovery.error };
  if (!discovery.registered) return { success: false, error: "Not registered" };
  if (!discovery.withdrawUrl) return { success: false, error: "No withdrawal endpoint found" };

  const result = await deleteResource(
    session,
    discovery.withdrawUrl,
    `${ACEVO_BASE}${discovery.userChampionshipUrl}`
  );
  invalidateEventPages(eventId);

  return { success: result.success, error: result.error };
}
