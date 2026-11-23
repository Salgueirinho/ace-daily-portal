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
  durationMinutes: number;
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
}
