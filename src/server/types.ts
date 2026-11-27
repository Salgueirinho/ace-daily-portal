/** One session's length as acevo.gg shows it: "20 min" or "3 laps". */
export interface SessionLength {
  value: number;
  unit: "min" | "laps";
}

/** Practice, qualifying and race lengths from the event card; a missing box is null. */
export interface RaceSessions {
  practice: SessionLength | null;
  qualifying: SessionLength | null;
  race: SessionLength | null;
}

export interface DailyRace {
  id: string;
  series: string;
  /** The car, when acevo.gg names one (only the signed-in registration form does). */
  car: string;
  /** The event's own blurb from acevo.gg. */
  description?: string;
  /** e.g. "Clear No Pitstops" */
  conditions?: string;
  carClass: string;
  track: string;
  trackLayout: string;
  startTime: string;
  registrationOpens: string;
  registrationCloses: string;
  /** The whole event, practice to flag ("You will need 28min+"); used to tell when it is over. */
  durationMinutes: number;
  /** Each session's length, from the event card; null when the card has none. */
  sessions?: RaceSessions | null;
  splits: number;
  registeredSplit: number | null;
  gridRatingMin: number;
  gridRatingMax: number;
  registeredCount: number;
  maxEntries: number;
  /** "scheduled": registration has not opened yet (acevo.gg opens it 4 h before). */
  status: "open" | "registered" | "scheduled" | "closed" | "in_progress" | "finished";
  /** Practice lobbies for the event: public, open to everyone, no registration. */
  practiceServers?: GameServer[];
  /**
   * The race server for a race you are registered for. acevo.gg reveals it shortly before
   * the start (`raceServerOpensAt`); null until then.
   */
  raceServer?: GameServer | null;
  raceServerOpensAt?: string;
  thumbnail: string;
  acevoEventId?: string;
  acevoRaceId?: string;
  /** Your registration's page on acevo.gg (/user_championships/:id), where its server shows. */
  acevoRegistrationPath?: string;
  /** The offcanvas form used to register, so the car list needs no second event-page fetch. */
  acevoRegisterFormPath?: string;
}

/** A multiplayer server as acevo.gg hands it out. */
export interface GameServer {
  name: string;
  password: string;
  /**
   * The game's own join string, "join:ip:port|password": what acevo.gg's Copy Details
   * button copies and AC EVO's server list pastes.
   */
  join: string;
}

/** One finished race in the player's history, from /drivers/me/results. */
export interface RaceResult {
  /** Stable across pages: event:race:class when acevo.gg gives all three. */
  id: string;
  position: number;
  /** The badge acevo.gg prints, e.g. "1st" (also for DNF-style entries). */
  positionText: string;
  /** ISO time of the race. */
  date: string;
  /** e.g. "Week 52 · Race 15" */
  round: string;
  series: string;
  eventId?: string;
  raceId?: string;
  classId?: string;
  /** The public classification page, e.g. /events/27217/results?filter_class_id=... */
  resultsPath?: string;
  /** thesimgrid.com's own leaderboard, when the row links to it. */
  externalUrl?: string;
}

export interface RaceResultPage {
  results: RaceResult[];
  page: number;
  nextPage: number | null;
}

/** One driver's line in a finished race's classification. */
export interface RaceClassificationRow {
  position: number;
  positionText: string;
  driver: string;
  driverId?: string;
  vehicle: string;
  laps: number;
  bestLap: string;
  raceTime: string;
  gridRating?: number;
  safetyRating?: string;
  cleanVotes?: number;
  crashyVotes?: number;
  points?: number;
}

export interface RaceClassification {
  eventId: string;
  raceId: string;
  classId: string;
  series: string;
  track: string;
  carClass: string;
  rows: RaceClassificationRow[];
}

export interface StandingsRound {
  position: number | null;
  points: number | null;
}

export interface StandingsRow {
  position: number;
  driver: string;
  driverId?: string;
  gridRating?: number;
  safetyRating?: string;
  /** One entry per round in `SeriesStandings.rounds`. */
  rounds: StandingsRound[];
  points: number;
}

export interface SeriesStandings {
  eventId: string;
  classId: string;
  series: string;
  /** Round labels from the table header, e.g. ["R1", "R2"]. */
  rounds: string[];
  rows: StandingsRow[];
  page: number;
  nextPage: number | null;
}

/** The signed-in player's ratings, from acevo.gg's header. A missing badge is null. */
export interface DriverRatings {
  /** Grid rating, e.g. 2809. */
  grid: number | null;
  /** Grid rating rank from its tooltip, e.g. "Silver". */
  gridRank: string | null;
  /** Safety rating, e.g. 40.62. */
  safety: number | null;
}

export interface AuthSession {
  authenticated: boolean;
  username?: string;
  steamId?: string;
  simGridToken?: string;
  cookies?: string;
  expiresAt?: string;
  /** acevo.gg rejected the stored cookies; the player has to sign in again. */
  expired?: boolean;
  /** When the cookies were last confirmed signed in against acevo.gg. */
  verifiedAt?: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  warning?: string;
  /** The action needs an acevo.gg sign-in. */
  needsSignIn?: boolean;
  /** acevo.gg's markup no longer matches what the portal reads; an update is needed. */
  stale?: boolean;
}
