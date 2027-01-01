import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { registryText } from "./windows-registry.ts";

/** Assetto Corsa EVO's Steam App ID (its Proton prefix lives under compatdata/3058630). */
export const ACE_APP_ID = "3058630";

export interface DiscoveryResult {
  path: string;
  exists: boolean;
  sizeBytes?: number;
}

type Env = Record<string, string | undefined>;

type ReadRegistry = typeof registryText;

/** Where Windows says Steam is: it can be installed on any drive. */
export function registeredSteamDirs(read: ReadRegistry = registryText): string[] {
  const dirs = [
    read("HKCU", "Software\\Valve\\Steam", "SteamPath"),
    read("HKLM", "SOFTWARE\\WOW6432Node\\Valve\\Steam", "InstallPath"),
  ];
  // Steam writes the first one as "d:/steam".
  return dirs.filter((dir) => dir !== null).map((dir) => dir.replace(/\//g, "\\"));
}

/** Where Windows says AC EVO is, from its entry under "Installed apps". */
export function registeredGameDir(read: ReadRegistry = registryText): string | null {
  const key = `SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App ${ACE_APP_ID}`;
  return read("HKLM", key, "InstallLocation");
}

/**
 * Where Windows says Saved Games is, when it was moved: it can be on any drive and have a
 * translated name, like "Parties enregistrées". Null when it is still in the user's profile.
 */
export function registeredSavedGamesDir(read: ReadRegistry = registryText): string | null {
  const key = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders";
  return read("HKCU", key, "{4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4}");
}

/** Steam folders to look in, before reading `libraryfolders.vdf`. */
export function steamRoots(platform: NodeJS.Platform = process.platform, env: Env = process.env): string[] {
  const home = env.HOME || env.USERPROFILE || "";
  const roots = new Set<string>();

  if (platform === "win32") {
    const pf = env.ProgramFiles || "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    roots.add(join(pf86, "Steam"));
    roots.add(join(pf, "Steam"));
    if (env.LOCALAPPDATA) roots.add(join(env.LOCALAPPDATA, "Steam"));
  } else {
    roots.add(join(home, ".steam", "steam"));
    roots.add(join(home, ".local", "share", "Steam"));
    // Flatpak and Snap installs.
    roots.add(join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"));
    roots.add(join(home, "snap", "steam", "common", ".local", "share", "Steam"));
  }

  return [...roots];
}

/** `path` values from a Steam libraryfolders.vdf (escaped Windows slashes included). */
export function parseLibraryFolders(vdf: string): string[] {
  const paths: string[] = [];
  for (const match of vdf.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)) {
    const path = match[1].replace(/\\\\/g, "\\").replace(/\\"/g, '"');
    if (path) paths.push(path);
  }
  return paths;
}

/** Steam roots plus every extra library listed by each root's libraryfolders.vdf. */
export function steamLibraries(platform: NodeJS.Platform = process.platform, env: Env = process.env): string[] {
  // The registry describes this PC, not the one a test passes in.
  const registered = env === process.env ? registeredSteamDirs() : [];
  const libraries = new Set([...registered, ...steamRoots(platform, env)]);
  for (const root of [...libraries]) {
    const file = join(root, "steamapps", "libraryfolders.vdf");
    try {
      if (!existsSync(file)) continue;
      for (const path of parseLibraryFolders(readFileSync(file, "utf-8"))) libraries.add(path);
    } catch {
      // unreadable library list: the known roots still work
    }
  }
  return [...libraries];
}

/**
 * All plausible `Saved Games\ACE` folders, best first. AC EVO saves under the Proton
 * prefix on Linux, so a plain `~/Saved Games/ACE` is only a last resort there.
 */
export function aceSavedGamesCandidates(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  libraries: string[] = steamLibraries(platform, env),
  read: ReadRegistry = registryText,
): string[] {
  if (env.ACE_SAVED_GAMES_DIR) return [env.ACE_SAVED_GAMES_DIR];

  const home = env.HOME || env.USERPROFILE || "";
  const candidates: string[] = [];

  if (platform === "win32") {
    const registered = registeredSavedGamesDir(read);
    if (registered) candidates.push(join(registered, "ACE"));
    if (env.USERPROFILE) candidates.push(join(env.USERPROFILE, "Saved Games", "ACE"));
  }

  for (const library of libraries) {
    candidates.push(
      join(
        library,
        "steamapps",
        "compatdata",
        ACE_APP_ID,
        "pfx",
        "drive_c",
        "users",
        "steamuser",
        "Saved Games",
        "ACE",
      ),
    );
  }

  candidates.push(join(home, "Saved Games", "ACE"));
  return [...new Set(candidates.filter(Boolean))];
}

/** The save folder to use: the override, else the first candidate that exists. */
export function aceSavedGamesDir(): string {
  const candidates = aceSavedGamesCandidates();
  return candidates.find((path) => existsSync(path)) ?? candidates[0];
}

const GAME_CANDIDATES = [
  "C:/Program Files (x86)/Steam/steamapps/common/Assetto Corsa EVO",
  "C:/Program Files/Steam/steamapps/common/Assetto Corsa EVO",
];

function gameCandidates(): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const key = candidate.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(candidate);
  };
  const registered = registeredGameDir();
  if (registered) add(registered);
  for (const candidate of GAME_CANDIDATES) add(candidate);
  for (const library of steamLibraries()) add(join(library, "steamapps", "common", "Assetto Corsa EVO"));
  return candidates;
}

function discover(candidates: string[], expectedFile?: string): DiscoveryResult[] {
  return candidates.map((candidate) => {
    const checkPath = expectedFile ? join(candidate, expectedFile) : candidate;
    const exists = existsSync(checkPath);
    let sizeBytes: number | undefined;
    if (exists && statSync(checkPath).isFile()) {
      sizeBytes = statSync(checkPath).size;
    }
    return { path: checkPath, exists, sizeBytes };
  });
}

export function discoverGame(): DiscoveryResult[] {
  return discover(gameCandidates(), "content.kspkg");
}

export function discoverSave(): DiscoveryResult[] {
  return discover(aceSavedGamesCandidates());
}

export function discoverAll() {
  return {
    game: discoverGame(),
    save: discoverSave(),
  };
}

/** The game's install folder, when it exists (the lifetime watcher looks for its processes). */
export function aceGameDir(): string | null {
  // An uninstalled copy can leave its folder behind in another library, so the folder that
  // really holds the game wins. Normalized: the fixed candidates use forward slashes, which
  // never match a Windows process path.
  const candidates = gameCandidates().filter((candidate) => existsSync(candidate));
  const best = candidates.find((candidate) => existsSync(join(candidate, "content.kspkg"))) ?? candidates[0];
  return best ? normalize(best) : null;
}

export function findExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
