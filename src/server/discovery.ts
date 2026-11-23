import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export interface DiscoveryResult {
  path: string;
  exists: boolean;
  sizeBytes?: number;
}

const HOME = process.env.HOME || process.env.USERPROFILE || "";

const GAME_CANDIDATES = [
  "C:/Program Files (x86)/Steam/steamapps/common/Assetto Corsa EVO",
  "C:/Program Files/Steam/steamapps/common/Assetto Corsa EVO",
  `${HOME}/.steam/steam/steamapps/common/Assetto Corsa EVO`,
  `${HOME}/.local/share/Steam/steamapps/common/Assetto Corsa EVO`,
];

const SAVE_CANDIDATES = [
  // Windows: %USERPROFILE%\Saved Games\ACE (the env var must be expanded, not written literally)
  ...(process.env.USERPROFILE ? [join(process.env.USERPROFILE, "Saved Games", "ACE")] : []),
  `${HOME}/.steam/steam/steamapps/compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE`,
  `${HOME}/.local/share/Steam/steamapps/compatdata/3058630/pfx/drive_c/users/steamuser/Saved Games/ACE`,
];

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
  return discover(GAME_CANDIDATES, "content.kspkg");
}

export function discoverSave(): DiscoveryResult[] {
  return discover(SAVE_CANDIDATES);
}

export function discoverAll() {
  return {
    game: discoverGame(),
    save: discoverSave(),
  };
}

export function findExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
