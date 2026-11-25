/**
 * "Is AC EVO still running?" -- the signal behind "close the companion with the game".
 *
 * The game cannot tell us it quit: the UI page disappears with the engine, and the file
 * bridge only shows activity while the portal is open. Watching the process is cheap and
 * survives crashes, so that is what this does. A probe is platform-specific:
 *
 *   Windows  processes whose executable lives under the game folder
 *   Linux    Proton's command lines carry the prefix path (.../compatdata/3058630)
 *
 * Safety rules, learned from a companion that must never vanish under the player:
 *   - quitting only becomes possible after the game has been seen at least once (the
 *     companion starts before the game when Steam runs the launch option);
 *   - a grace period and several consecutive misses are required;
 *   - a probe that cannot run at all disables the watcher instead of guessing.
 */
export interface PresenceProbe {
  command: string[];
  running: (exitCode: number, stdout: string) => boolean;
}

export interface PresenceState {
  startedAt: number;
  /** The game has been observed at least once this session. */
  seen: boolean;
  /** Consecutive polls that reported "not running". */
  misses: number;
}

export interface ObserveOptions {
  graceMs: number;
  missesBeforeQuit: number;
}

export interface PresenceDecision {
  state: PresenceState;
  quit: boolean;
}

function powershellLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * The process probe for this platform, or null when presence cannot be told. Exposed
 * (and injectable) so tests and `doctor` can describe it without running anything.
 */
export function gameProbe(platform: NodeJS.Platform, gameDir: string | null): PresenceProbe | null {
  if (platform === "win32") {
    if (!gameDir) return null;
    // Process paths always use backslashes, and the trailing one keeps a sibling folder
    // ("Assetto Corsa EVO Dedicated Server") from looking like the game.
    const folder = gameDir.replace(/\//g, "\\").replace(/\\+$/, "");
    const prefix = powershellLiteral(`${folder}\\`);
    return {
      command: [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith('${prefix}', [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1; if ($p) { 'running' }`,
      ],
      running: (exitCode, stdout) => exitCode === 0 && stdout.toLowerCase().includes("running"),
    };
  }
  if (platform === "linux") {
    // Proton's wine processes carry the game as a Windows path (Z:\home\...), while a
    // native build uses the POSIX folder. Match either, plus the prefix path.
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const parts = ["compatdata/3058630"];
    if (gameDir) {
      parts.unshift(escape(gameDir));
      parts.unshift(escape(`Z:${gameDir.replace(/\//g, "\\")}`));
    }
    return {
      command: ["pgrep", "-f", parts.join("|")],
      running: (exitCode) => exitCode === 0,
    };
  }
  return null;
}

export interface ProbeResult {
  code: number;
  stdout: string;
}

export const PROBE_TIMEOUT_MS = 8000;

/**
 * Run a probe; a timeout or missing binary is "unknown" (-1). Asynchronous on purpose: the
 * Windows probe takes about a second, and the server and the in-game bridge share this thread.
 */
export async function runProbe(probe: PresenceProbe, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
  try {
    const proc = Bun.spawn(probe.command, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      timeout: timeoutMs,
    });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (proc.signalCode) return { code: -1, stdout: "" }; // timed out
    return { code, stdout };
  } catch {
    return { code: -1, stdout: "" };
  }
}

/**
 * One poll. `running` is null when the probe could not answer; that neither counts as a
 * sighting nor as a miss, so a flaky probe never looks like "the game quit".
 */
export function observePresence(
  state: PresenceState,
  running: boolean | null,
  now: number,
  options: ObserveOptions,
): PresenceDecision {
  if (running === null) return { state, quit: false };
  if (running) return { state: { ...state, seen: true, misses: 0 }, quit: false };
  if (!state.seen) return { state, quit: false };

  const misses = state.misses + 1;
  const quit = now - state.startedAt >= options.graceMs && misses >= options.missesBeforeQuit;
  return { state: { ...state, misses }, quit };
}

export const PRESENCE_POLL_MS = 10_000;
export const PRESENCE_GRACE_MS = 90_000;
export const PRESENCE_MISSES = 2;

export interface StartPresenceOptions {
  probe: PresenceProbe | null;
  onQuit: () => void;
  log?: (message: string) => void;
  pollMs?: number;
  graceMs?: number;
  missesBeforeQuit?: number;
  now?: () => number;
  run?: (probe: PresenceProbe) => ProbeResult | Promise<ProbeResult>;
}

export interface PresenceHandle {
  /** Stop polling without quitting. */
  stop: () => void;
  /** Whether the game has been seen this session. */
  sawGame: () => boolean;
}

/** Poll until the game has been seen and then gone. Null when no probe is available. */
export function startPresence(options: StartPresenceOptions): PresenceHandle | null {
  const log = options.log || (() => {});
  if (!options.probe) {
    log("cannot tell when AC EVO closes on this platform; the companion stays running");
    return null;
  }

  const now = options.now || Date.now;
  const run = options.run || runProbe;
  const pollMs = options.pollMs ?? PRESENCE_POLL_MS;
  const graceMs = options.graceMs ?? PRESENCE_GRACE_MS;
  const missesBeforeQuit = options.missesBeforeQuit ?? PRESENCE_MISSES;
  let state: PresenceState = { startedAt: now(), seen: false, misses: 0 };
  let done = false;
  let polling = false;

  const poll = async () => {
    if (done || polling) return;
    polling = true;
    let result: ProbeResult;
    try {
      result = await run(options.probe as PresenceProbe);
    } catch {
      result = { code: -1, stdout: "" };
    } finally {
      polling = false;
    }
    if (done) return; // stopped while the probe was running
    const running = result.code === -1 ? null : options.probe!.running(result.code, result.stdout);
    const decision = observePresence(state, running, now(), { graceMs, missesBeforeQuit });
    state = decision.state;
    if (decision.quit) {
      done = true;
      clearInterval(timer);
      log("AC EVO closed; closing the companion");
      options.onQuit();
    }
  };

  const timer = setInterval(() => void poll(), pollMs);
  // The first probe runs after the current tick: PowerShell takes a moment on Windows and
  // starting the server should not wait for it.
  const first = setTimeout(() => void poll(), 0);

  return {
    stop: () => {
      done = true;
      clearInterval(timer);
      clearTimeout(first);
    },
    sawGame: () => state.seen,
  };
}
