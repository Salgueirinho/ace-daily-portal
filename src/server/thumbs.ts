/**
 * Race pictures for the in-game portal.
 *
 * The game's UI cannot reach the internet, but it reads loose files under mods\uiresources
 * (see bridge.ts). So the companion saves each race's picture from acevo.gg's CDN into
 * dailyportal-live\thumbs, and the snapshot tells the portal which races have one.
 *
 * Only JPEG and PNG from known hosts are saved, and pictures no current race uses are deleted.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where acevo.gg serves event pictures from. */
export const THUMB_HOSTS = new Set(["cdn.thesimgrid.com"]);
const MAX_BYTES = 2 * 1024 * 1024;
const RETRY_MS = 10 * 60_000;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };

export interface RaceWithThumb {
  id: string;
  thumbnail?: string;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** The file name a picture is saved under, without its extension. */
export function thumbName(url: string): string {
  return Bun.hash(url).toString(16);
}

export function thumbAllowed(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && THUMB_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export interface ThumbCache {
  /**
   * Race id -> the picture's path as the portal loads it (relative to uiresources), for the
   * pictures already saved. Starts downloading the missing ones; `onSaved` runs after each.
   */
  sync: (races: RaceWithThumb[]) => Record<string, string>;
}

export function thumbCache(
  liveDir: string,
  options: { fetcher?: Fetcher; onSaved?: () => void; log?: (text: string) => void } = {},
): ThumbCache {
  const dir = join(liveDir, "thumbs");
  const fetcher = options.fetcher ?? fetch;
  const log = options.log ?? ((text: string) => console.log(`[thumbs] ${text}`));
  const saved = new Map<string, string>(); // name -> file name
  const busy = new Set<string>();
  const failed = new Map<string, number>(); // name -> when it failed
  // The folder is made with the first picture, so nothing is created for a game never launched.
  if (existsSync(dir)) for (const file of readdirSync(dir)) saved.set(file.replace(/\.\w+$/, ""), file);

  const download = async (name: string, url: string) => {
    busy.add(name);
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
      const type = (response.headers.get("content-type") || "").split(";")[0].trim();
      const ext = TYPES[type];
      if (!response.ok || !ext) throw new Error(`${response.status} ${type || "no type"}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_BYTES) throw new Error(`${bytes.length} bytes`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${name}.${ext}`), bytes);
      saved.set(name, `${name}.${ext}`);
      options.onSaved?.();
    } catch (err) {
      failed.set(name, Date.now());
      log(`could not save ${url}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busy.delete(name);
    }
  };

  return {
    sync: (races) => {
      const paths: Record<string, string> = {};
      const used = new Set<string>();
      for (const race of races) {
        if (!thumbAllowed(race.thumbnail)) continue;
        const name = thumbName(race.thumbnail);
        used.add(name);
        const file = saved.get(name);
        if (file) {
          paths[race.id] = `dailyportal-live/thumbs/${file}`;
        } else if (!busy.has(name) && Date.now() - (failed.get(name) ?? 0) > RETRY_MS) {
          void download(name, race.thumbnail);
        }
      }
      // An empty list is more likely a failed fetch than a day without races: keep the files.
      if (races.length) {
        for (const [name, file] of saved) {
          if (used.has(name) || busy.has(name)) continue;
          try {
            rmSync(join(dir, file), { force: true });
            saved.delete(name);
          } catch {
            // in use: the next sync tries again
          }
        }
      }
      return paths;
    },
  };
}
