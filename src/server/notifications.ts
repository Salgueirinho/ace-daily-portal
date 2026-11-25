/**
 * Race notification rules, shared by the desktop notifier and the in-game bridge.
 *
 * Only state *changes* are announced: a race whose registration just opened, a registered
 * race whose server just appeared, and the 10-minute warning. Seen keys are persisted so a
 * restart does not repeat a warning.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";
import type { DailyRace } from "./types.ts";

export type NotificationKind = "registration-open" | "server-open" | "starting";

export interface NotificationEvent {
  id: string;
  kind: NotificationKind;
  raceId: string;
  title: string;
  body: string;
  at: number;
}

interface RaceState {
  status: DailyRace["status"];
  serverOpen: boolean;
  startTime: number;
}

export interface NotificationCenterOptions {
  initialSeen?: Record<string, number>;
  now?: () => number;
  notify?: (event: NotificationEvent) => void;
  persist?: (seen: Record<string, number>) => void;
  /** At most one registration-open event per series. Default true. */
  registrationPerSeries?: boolean;
}

const SEEN_MAX_AGE_MS = 3 * 24 * 60 * 60_000;
const RECENT_MAX_AGE_MS = 2 * 60_000;
const STARTING_WINDOW_MS = 10 * 60_000;
const REGISTRATION_OPEN_WINDOW_MS = 8 * 60 * 60_000;
/** After a restart, only "just opened" registrations are worth announcing. */
const REGISTRATION_RECENT_MS = 10 * 60_000;
const MAX_RECENT_EVENTS = 10;

const NOTIFICATIONS_PATH = join(dataDir(), "notifications.json");

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  // 24 h like the portal. Bun ignores the Windows region here and would say "09:30 PM".
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function openedRecently(race: DailyRace, now: number): boolean {
  if (!race.registrationOpens) return false;
  const opens = Date.parse(race.registrationOpens);
  return Number.isFinite(opens) && now >= opens && now - opens <= REGISTRATION_RECENT_MS;
}

export class NotificationCenter {
  private readonly states = new Map<string, RaceState>();
  private readonly seen: Map<string, number>;
  private readonly now: () => number;
  private readonly notify?: (event: NotificationEvent) => void;
  private readonly persist?: (seen: Record<string, number>) => void;
  private readonly registrationPerSeries: boolean;
  private recent: NotificationEvent[] = [];
  private changed = false;

  constructor(options: NotificationCenterOptions = {}) {
    this.seen = new Map(Object.entries(options.initialSeen ?? {}));
    this.now = options.now ?? Date.now;
    this.notify = options.notify;
    this.persist = options.persist;
    this.registrationPerSeries = options.registrationPerSeries ?? true;
  }

  /** Compare a race list with the previous one, fire new events, return them. */
  update(races: DailyRace[]): NotificationEvent[] {
    const now = this.now();
    const events: NotificationEvent[] = [];
    const registrationCandidates: DailyRace[] = [];
    const next = new Map<string, RaceState>();

    for (const [id, at] of this.seen) {
      if (now - at > SEEN_MAX_AGE_MS) {
        this.seen.delete(id);
        this.changed = true;
      }
    }

    for (const race of races) {
      const start = Date.parse(race.startTime);
      const previous = this.states.get(race.id);
      next.set(race.id, {
        status: race.status,
        serverOpen: Boolean(race.raceServer),
        startTime: start,
      });

      if (!Number.isFinite(start)) continue;

      if (race.status === "registered") {
        const stillRunning = start + Math.max(race.durationMinutes || 0, 30) * 60_000 > now;
        if (race.raceServer && stillRunning) {
          const event = this.fire(
            "server-open",
            race,
            now,
            "Your server is open",
            `${race.series} · ${race.track} — open the portal to join.`,
          );
          if (event) events.push(event);
        }

        const left = start - now;
        if (left > 0 && left <= STARTING_WINDOW_MS) {
          const minutes = Math.max(1, Math.ceil(left / 60_000));
          const event = this.fire(
            "starting",
            race,
            now,
            "Race starts soon",
            `${race.series} · ${race.track} in ${minutes} min.`,
          );
          if (event) events.push(event);
        }
        continue;
      }

      if (race.status !== "open" || start <= now || start - now > REGISTRATION_OPEN_WINDOW_MS) continue;
      const justOpened = previous ? previous.status === "scheduled" : openedRecently(race, now);
      if (justOpened) registrationCandidates.push(race);
    }

    for (const race of this.pickRegistrations(registrationCandidates)) {
      const event = this.fire(
        "registration-open",
        race,
        now,
        "Registration open",
        `${race.series} · ${race.track} at ${clock(race.startTime)}.`,
      );
      if (event) events.push(event);
    }

    this.states.clear();
    for (const [id, state] of next) this.states.set(id, state);

    if (events.length) {
      this.recent.push(...events);
      this.recent = this.recent.filter((event) => now - event.at <= RECENT_MAX_AGE_MS).slice(-MAX_RECENT_EVENTS);
    }
    if (events.length || this.changed) this.save();
    this.changed = false;
    return events;
  }

  /** Events for the in-game bridge: recent enough to show, not an archive. */
  recentEvents(windowMs = RECENT_MAX_AGE_MS): NotificationEvent[] {
    const cutoff = this.now() - windowMs;
    this.recent = this.recent.filter((event) => event.at >= cutoff);
    return this.recent.slice(-MAX_RECENT_EVENTS);
  }

  private pickRegistrations(candidates: DailyRace[]): DailyRace[] {
    const fresh = candidates.filter((race) => !this.seen.has(`registration-open:${race.id}`));
    if (!this.registrationPerSeries) return fresh;

    const earliest = new Map<string, DailyRace>();
    for (const race of fresh) {
      const current = earliest.get(race.series);
      if (!current || Date.parse(race.startTime) < Date.parse(current.startTime)) {
        earliest.set(race.series, race);
      }
    }
    return [...earliest.values()];
  }

  private fire(
    kind: NotificationKind,
    race: DailyRace,
    now: number,
    title: string,
    body: string,
  ): NotificationEvent | null {
    const id = `${kind}:${race.id}`;
    if (this.seen.has(id)) return null;

    const event: NotificationEvent = { id, kind, raceId: race.id, title, body, at: now };
    this.seen.set(id, now);
    this.changed = true;
    this.notify?.(event);
    return event;
  }

  private save(): void {
    if (!this.persist) return;
    const record: Record<string, number> = {};
    for (const [id, at] of this.seen) record[id] = at;
    this.persist(record);
  }
}

/** Read persisted seen keys; malformed files are ignored. */
export function loadSeen(path = NOTIFICATIONS_PATH): Record<string, number> {
  try {
    const doc = JSON.parse(readFileSync(path, "utf-8")) as { seen?: unknown };
    if (!doc || typeof doc.seen !== "object" || doc.seen === null) return {};
    const seen: Record<string, number> = {};
    for (const [id, at] of Object.entries(doc.seen as Record<string, unknown>)) {
      if (typeof at === "number" && Number.isFinite(at)) seen[id] = at;
    }
    return seen;
  } catch {
    return {};
  }
}

/** Persist seen keys atomically and privately. */
export function saveSeen(seen: Record<string, number>, path = NOTIFICATIONS_PATH): void {
  const temporary = `${path}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ v: 1, seen }), { mode: 0o600 });
    renameSync(temporary, path);
  } catch {
    // Notifications are best-effort; a read-only data folder must not break the server.
  }
}

export function notificationsEnabled(): boolean {
  return process.env.ACE_DAILY_PORTAL_NOTIFICATIONS !== "off";
}
