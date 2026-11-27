/**
 * Builds the DailyPortal app for the ACE UI App Loader, and optionally installs it.
 *
 *   bun run build:app-loader             build into dist/ACEUIAppLoader/
 *   bun run build:app-loader --install   ...and copy it into Saved Games\ACE
 *
 * The output is laid out as the contents of `Saved Games\ACE`, exactly like the loader's
 * own app releases, so installing is a merge of that folder:
 *
 *   mods/uiresources/ACEUIAppLoader/dailyportal/   app.json + the files it lists
 *   Video/ACEUIAppLoader-dailyportal.settingspreset   the EMPTY marker the loader looks for
 *
 * The loader finds apps through the game's video-preset list, so the marker has to be a
 * 0-byte `.settingspreset` in `Video` (a non-empty one breaks the whole preset list).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aceSavedGamesDir } from "../server/discovery.ts";

const APP_NAME = "dailyportal";
const PROJECT_ROOT = join(import.meta.dir, "..", "..");
const SHARED_DIR = join(PROJECT_ROOT, "src", "ui", "app");
const INGAME_DIR = join(PROJECT_ROOT, "src", "ui", "ingame");
const DIST_ROOT = join(PROJECT_ROOT, "dist", "ACEUIAppLoader");

const APP_REL = join("mods", "uiresources", "ACEUIAppLoader", APP_NAME);
const MARKER_REL = join("Video", `ACEUIAppLoader-${APP_NAME}.settingspreset`);
const LOADER_PACKAGE_REL = join("mods", "ACEUIAppLoader.kspkg");

/** Where each file listed in app.json comes from. Exported so tests can catch drift. */
export const SOURCES: Record<string, string> = {
  "portal.js": join(SHARED_DIR, "portal.js"),
  "portal.css": join(SHARED_DIR, "portal.css"),
  "dailyportal.js": join(INGAME_DIR, "dailyportal.js"),
  "dailyportal.css": join(INGAME_DIR, "dailyportal.css"),
};

/**
 * Things Coherent Gameface silently ignores or breaks on. A match is a warning, not a
 * failure, but every one of them has cost somebody a game launch.
 */
const CSS_PITFALLS: Array<[RegExp, string]> = [
  [/display\s*:\s*(inline-)?grid/i, "CSS grid is not supported in Gameface"],
  [/text-transform/i, "text-transform is ignored in Gameface"],
  [/(^|[;{\s])gap\s*:/i, "gap is not reliable in Gameface; use margins"],
  [/overflow(-y)?\s*:\s*(auto|scroll)/i, "overflow:auto does not scroll in Gameface (fine if a scroller replaces it)"],
  [
    /margin(-left|-right|-top|-bottom)?\s*:[^;}]*\bauto\b/i,
    "auto margins are ignored in Gameface; use flex-grow or justify-content",
  ],
];

export interface AppLoaderBuild {
  outputDir: string;
  appDir: string;
  markerPath: string;
  files: string[];
  warnings: string[];
}

export interface AppLoaderInstall {
  aceDir: string;
  appDir: string;
  markerPath: string;
  loaderInstalled: boolean;
}

export function defaultAceDir(): string {
  // Same detection as the server, so ACE_SAVED_GAMES_DIR and Proton paths apply here too.
  return aceSavedGamesDir();
}

export function buildAppLoaderPackage(): AppLoaderBuild {
  const manifest = JSON.parse(readFileSync(join(INGAME_DIR, "app.json"), "utf-8")) as {
    styles?: string[];
    scripts?: string[];
    files?: string[];
  };
  const listed = [...(manifest.styles || []), ...(manifest.scripts || []), ...(manifest.files || [])];
  const warnings: string[] = [];

  for (const file of listed) {
    // The loader refuses names with separators; a folder-looking request crashes the game.
    if (/[\\/]/.test(file) || !/\.[a-z0-9]+$/i.test(file)) {
      throw new Error(`app.json lists "${file}": entries must be plain file names with an extension`);
    }
    if (!SOURCES[file] || !existsSync(SOURCES[file])) {
      throw new Error(`app.json lists "${file}" but there is no source for it`);
    }
  }

  rmSync(DIST_ROOT, { recursive: true, force: true });
  const appDir = join(DIST_ROOT, APP_REL);
  mkdirSync(appDir, { recursive: true });

  cpSync(join(INGAME_DIR, "app.json"), join(appDir, "app.json"));
  for (const file of listed) {
    cpSync(SOURCES[file], join(appDir, file));
    if (file.endsWith(".css")) {
      const css = readFileSync(SOURCES[file], "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [pattern, why] of CSS_PITFALLS) {
        if (pattern.test(css)) warnings.push(`${file}: ${why}`);
      }
    }
  }

  const markerPath = join(DIST_ROOT, MARKER_REL);
  mkdirSync(join(DIST_ROOT, "Video"), { recursive: true });
  writeFileSync(markerPath, "");

  return { outputDir: DIST_ROOT, appDir, markerPath, files: ["app.json", ...listed], warnings };
}

/** Install into Saved Games\ACE with the same code DailyPortal.exe uses (keeps bridge.json). */
export async function installAppLoaderPackage(aceDir = defaultAceDir()): Promise<AppLoaderInstall> {
  if (!existsSync(aceDir)) {
    throw new Error(`AC EVO save folder not found: ${aceDir} (start the game once first)`);
  }
  const { installApp, loaderInstalled } = await import("../server/install.ts");
  const installed = await installApp(aceDir);
  return {
    aceDir,
    appDir: installed.dir,
    markerPath: join(aceDir, MARKER_REL),
    loaderInstalled: loaderInstalled(aceDir),
  };
}

async function main() {
  const install = process.argv.includes("--install");

  console.log("Building DailyPortal for the ACE UI App Loader…");
  const build = buildAppLoaderPackage();
  console.log(`✓ Built ${build.outputDir}`);
  for (const file of build.files) console.log(`    ${join(APP_REL, file)}`);
  console.log(`    ${MARKER_REL}  (empty marker)`);
  for (const warning of build.warnings) console.log(`  ! ${warning}`);

  if (!install) {
    console.log("");
    console.log("To install, run:  bun run build:app-loader --install");
    console.log(`  (or merge ${build.outputDir} into %USERPROFILE%\\Saved Games\\ACE yourself)`);
    return;
  }

  const result = await installAppLoaderPackage();
  console.log("");
  console.log(`✓ Installed into ${result.aceDir}`);
  console.log(`    ${result.appDir}`);
  console.log(`    ${result.markerPath}`);
  console.log("");
  if (!result.loaderInstalled) {
    console.log("! The ACE UI App Loader itself is not installed (no mods\\ACEUIAppLoader.kspkg).");
    console.log("  Download it from https://github.com/dreasgrech/ACEUIAppLoader/releases/latest");
    console.log("  (the zip WITHOUT -alternate) and merge its mods folder into Saved Games\\ACE.");
    console.log("");
  }
  console.log("Next:");
  console.log("  1. Start the companion server:  bun run server   (leave it running)");
  console.log("  2. Launch AC EVO. Look for the DAILY PORTAL launcher, or press F7.");
  console.log("     In the car, the app drawer (mouse to the right edge) switches it on/off.");
  console.log("  3. Problems? Search the newest Saved Games\\ACE\\Logs file for [DailyPortal].");
}

if (import.meta.main) {
  await main();
}
