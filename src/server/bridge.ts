/**
 * The in-game file bridge.
 *
 * AC EVO's UI engine (Coherent Gameface) has no network access from a page: WebSockets
 * are not implemented and every XMLHttpRequest goes to the game's resource handler, which
 * only serves local files. Measured in game (0.9.1+release.6, with the App Loader; the
 * file side is confirmed again on 0.10.2 with our own package):
 *
 *   ws://127.0.0.1                     "Websockets ... implementation is not provided"
 *   http://127.0.0.1/health            404, "Failed loading resource"
 *   dailyportal-live/bridge.json       200 -- loose files under mods\uiresources are readable
 *   dailyportal-live/bridge.json?t=1   404 -- no query strings
 *   STORAGE.set(key, v) + save(key)    saved to Saved Games\ACE\ui_storage.uistorage at once
 *
 * So the two directions are:
 *
 *   game -> server  the portal writes its pending requests under the storage key
 *                   "dailyportal.outbox"; we watch ui_storage.uistorage and read them.
 *   server -> game  we write mods\uiresources\dailyportal-live\bridge.json (outside js\,
 *                   which the game caches at startup): a heartbeat, a snapshot of the race
 *                   list and sign-in state, and the answers to recent requests. The portal
 *                   polls it.
 *
 * bridge.json carries server join strings (with their passwords) for your own races: it
 * stays in your own Saved Games folder and is never sent anywhere.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aceSavedGamesDir } from "./discovery.ts";

export { aceSavedGamesDir };

export const OUTBOX_KEY = "dailyportal.outbox";
const BRIDGE_FILE = "bridge.json";
const HEARTBEAT_MS = 3_000;
const STORAGE_POLL_MS = 200;
const RESPONSE_KEEP_MS = 2 * 60_000;
const REQUEST_MAX_AGE_MS = 2 * 60_000;
const ALLOWED_PREFIXES = ["/api/", "/auth/", "/health"];

export interface BridgeRequest {
  id: string;
  method?: string;
  path?: string;
  body?: unknown;
  t?: number;
}

export type BridgeHandler = (method: string, path: string, body: unknown) => Promise<{ status: number; body: unknown }>;
export type SnapshotProvider = () => Promise<Record<string, unknown>>;

// ----------------------------------------------------------- ui_storage reader

function readVarint(buf: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (pos >= buf.length) throw new Error("truncated varint");
    const byte = buf[pos++];
    result += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return [result, pos];
    shift += 7;
  }
}

/** Iterate the fields of one protobuf message: [field number, wire type, payload]. */
function* fields(buf: Uint8Array): Generator<[number, number, Uint8Array | number]> {
  let pos = 0;
  while (pos < buf.length) {
    let key: number;
    [key, pos] = readVarint(buf, pos);
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) {
      let value: number;
      [value, pos] = readVarint(buf, pos);
      yield [field, wire, value];
    } else if (wire === 2) {
      let len: number;
      [len, pos] = readVarint(buf, pos);
      yield [field, wire, buf.subarray(pos, pos + len)];
      pos += len;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
}

/**
 * ui_storage.uistorage is a protobuf: repeated field 1 = { 1: key, 2: value }, the
 * value being the JSON text the UI stored. Returns the raw value text for `key`.
 */
export function readStorageValue(bytes: Uint8Array, key: string): string | null {
  const decoder = new TextDecoder();
  for (const [field, wire, entry] of fields(bytes)) {
    if (field !== 1 || wire !== 2 || typeof entry === "number") continue;
    let entryKey = "";
    let entryValue: Uint8Array | null = null;
    for (const [f, w, v] of fields(entry)) {
      if (w !== 2 || typeof v === "number") continue;
      if (f === 1) entryKey = decoder.decode(v);
      else if (f === 2) entryValue = v;
    }
    if (entryKey === key && entryValue) return decoder.decode(entryValue);
  }
  return null;
}

/** The engine JSON-encodes what the UI stores; a string value may be encoded twice. */
export function parseOutbox(text: string | null): BridgeRequest[] {
  if (!text) return [];
  let value: unknown = JSON.parse(text);
  if (typeof value === "string") value = JSON.parse(value);
  const requests = (value as { requests?: unknown })?.requests;
  return Array.isArray(requests) ? (requests as BridgeRequest[]).filter((r) => r && typeof r.id === "string") : [];
}

// ------------------------------------------------------------------- bridge

export interface BridgeOptions {
  handler: BridgeHandler;
  snapshot: SnapshotProvider;
  log?: (text: string) => void;
}

export interface Bridge {
  appDir: string;
  inject: (requests: BridgeRequest[]) => void;
  poke: () => void;
  stop: () => void;
}

export function startBridge(options: BridgeOptions): Bridge | null {
  const log = options.log || ((text: string) => console.log(`[bridge] ${text}`));
  const aceDir = aceSavedGamesDir();
  const appDir = join(aceDir, "mods", "uiresources", "dailyportal-live");
  const storagePath = join(aceDir, "ui_storage.uistorage");

  if (!existsSync(aceDir)) {
    log(`${aceDir} does not exist (launch AC EVO once); bridge off`);
    return null;
  }

  const responses = new Map<string, { status: number; body: unknown; at: number }>();
  const seen = new Map<string, number>(); // request id -> when first seen
  let snapshot: Record<string, unknown> = {};
  let seq = 0;
  let storageMtime = 0;
  let writeTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const writeBridge = () => {
    writeTimer = null;
    const now = Date.now();
    for (const [id, r] of responses) if (now - r.at > RESPONSE_KEEP_MS) responses.delete(id);
    const doc = {
      v: 1,
      server: "ace-daily-portal",
      seq: ++seq,
      written: now,
      snapshot,
      responses: Object.fromEntries(responses),
    };
    const target = join(appDir, BRIDGE_FILE);
    const temp = `${target}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(doc));
      renameSync(temp, target);
    } catch (err) {
      // The game may be reading it this instant; the next write goes through.
      if (!writeTimer) writeTimer = setTimeout(writeBridge, 100);
    }
  };

  const scheduleWrite = (delay = 0) => {
    if (stopped) return;
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = setTimeout(writeBridge, delay);
  };

  const refreshSnapshot = async () => {
    try {
      snapshot = await options.snapshot();
    } catch (err) {
      log(`snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    scheduleWrite();
  };

  const handle = async (req: BridgeRequest) => {
    const method = (req.method || "GET").toUpperCase();
    const path = req.path || "/";
    let result: { status: number; body: unknown };
    if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p))) {
      result = { status: 404, body: { success: false, error: "Not found" } };
    } else {
      try {
        result = await options.handler(method, path, req.body);
      } catch (err) {
        result = { status: 500, body: { success: false, error: err instanceof Error ? err.message : String(err) } };
      }
    }
    responses.set(req.id, { ...result, at: Date.now() });
    log(`${method} ${path} -> ${result.status}`);
    // Mutations change what the snapshot should say.
    if (method !== "GET") await refreshSnapshot();
    else scheduleWrite();
  };

  const accept = (requests: BridgeRequest[]) => {
    const now = Date.now();
    for (const req of requests) {
      if (seen.has(req.id)) continue;
      seen.set(req.id, now);
      if (req.t && now - req.t > REQUEST_MAX_AGE_MS) continue; // left over from an old session
      void handle(req);
    }
    for (const [id, at] of seen) if (now - at > 10 * RESPONSE_KEEP_MS) seen.delete(id);
  };

  const pollStorage = () => {
    if (stopped) return;
    let mtime = 0;
    try {
      mtime = statSync(storagePath).mtimeMs;
    } catch {
      return;
    }
    if (mtime === storageMtime) return;
    storageMtime = mtime;

    let requests: BridgeRequest[];
    try {
      requests = parseOutbox(readStorageValue(readFileSync(storagePath), OUTBOX_KEY));
    } catch (err) {
      // Caught mid-write by the game; the next change of mtime reads it again.
      storageMtime = 0;
      return;
    }

    accept(requests);
  };

  // Requests already in the outbox when we start are from before: mark them seen.
  try {
    storageMtime = statSync(storagePath).mtimeMs;
    for (const req of parseOutbox(readStorageValue(readFileSync(storagePath), OUTBOX_KEY)))
      seen.set(req.id, Date.now());
  } catch {
    // no storage yet
  }

  mkdirSync(appDir, { recursive: true });
  const pollTimer = setInterval(pollStorage, STORAGE_POLL_MS);
  const heartbeatTimer = setInterval(() => void refreshSnapshot(), HEARTBEAT_MS);
  void refreshSnapshot();
  log(`on: ${join(appDir, BRIDGE_FILE)} <- ${storagePath} [${OUTBOX_KEY}]`);

  return {
    appDir,
    /** Feed requests in directly: the browser preview of the in-game app uses this. */
    inject: (requests: BridgeRequest[]) => accept(requests),
    poke: () => void refreshSnapshot(),
    stop: () => {
      stopped = true;
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      if (writeTimer) clearTimeout(writeTimer);
    },
  };
}
