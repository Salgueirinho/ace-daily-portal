/**
 * Builds and installs DailyPortal.kspkg into `Saved Games\ACE\mods`.
 *
 * Two overrides, so either one is enough to get in:
 *   - `uiresources\js\cohtml.js`, the engine script every UI page loads first, with a short
 *     boot line appended that adds `<script src="dailyportal/portal.js">` to the page;
 *   - `uiresources\menu.html`, with that script tag added to its <head>.
 * Both are the player's own stock copies, read from their content.kspkg at build time, so
 * they always match their game version. Everything else lives under new paths, which
 * always resolve. portal.js logs which way it came in.
 *
 * An override only works if the game's lookup returns our record rather than the stock one.
 * `lookup.ts` replays the game's sort; we add padding directory records until it says ours
 * wins with the mods currently installed. Installing or removing another .kspkg can change
 * the answer, so the build has to run again then.
 */
import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PackageReader, pathHash } from "../kspkg/format.ts";
import { resolve } from "../kspkg/lookup.ts";
import { type PackFile, type PackInput, pack, packageHashes } from "../kspkg/pack.ts";
import portalCss from "../ui/game/portal.css" with { type: "text" };
import portalJs from "../ui/game/portal.js" with { type: "text" };
import { type CarPictures, carPictures } from "./cars.ts";

export const PACKAGE_NAME = "DailyPortal.kspkg";
export const COHTML = "uiresources\\js\\cohtml.js";
export const MENU = "uiresources\\menu.html";
/** The game's car pictures by name, for portal.js; made from the player's own content.kspkg. */
export const CARS = "uiresources\\dailyportal\\cars.js";
/** Embedded as text, so the compiled exe carries them. */
export const UI_FILES: Record<string, string> = { "portal.js": portalJs, "portal.css": portalCss };
const PAD_PARENT = "uiresources\\dailyportal\\pad";
/** Layouts tried before giving up; about one in ten wins, so this is never reached in practice. */
const MAX_TRIES = 2000;

/** Appended to the stock cohtml.js; must never throw into the game's own script. */
export const BOOT = `
;(function () {
  try {
    if (window.__dailyPortalBoot) { return; }
    window.__dailyPortalBoot = true;
    var add = function () {
      var page = String(window.location.pathname || "").replace(/\\\\/g, "/").split("/").pop();
      var script = document.createElement("script");
      script.src = "dailyportal/portal.js";
      script.setAttribute("data-page", page);
      script.setAttribute("data-via", "cohtml.js");
      (document.head || document.documentElement).appendChild(script);
    };
    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", add); } else { add(); }
  } catch (e) {
    console.log("[DailyPortal] boot failed: " + e);
  }
})();
`;

/** mods\*.kspkg in the order the game adds them (the filesystem's: NTFS sorts by upper-cased name). */
export function modOrder(names: string[]): string[] {
  const upper = (s: string) => s.toUpperCase();
  return [...names].sort((a, b) => (upper(a) < upper(b) ? -1 : upper(a) > upper(b) ? 1 : 0));
}

export interface BuildResult {
  bytes: Uint8Array;
  padding: number;
  /** Package index of the record each override resolves to; ours is `ourIndex`. */
  ourIndex: number;
  otherMods: string[];
}

export function buildPackage(gameDir: string, modsDir: string): BuildResult {
  const content = new PackageReader(join(gameDir, "content.kspkg"));
  let stockCohtml: Uint8Array;
  let stockMenu: string;
  let contentHashes: BigUint64Array;
  let cars: CarPictures = {};
  try {
    const read = (path: string) => {
      const record = content.entries.find((e) => e.path === path);
      if (!record) throw new Error(`content.kspkg has no ${path}`);
      return content.read(record);
    };
    stockCohtml = read(COHTML);
    stockMenu = new TextDecoder().decode(read(MENU));
    contentHashes = BigUint64Array.from(content.entries.map((e) => e.hash));
    try {
      const byPath = new Map(content.entries.map((e) => [e.path, e]));
      cars = carPictures(byPath.keys(), (path) => {
        const record = byPath.get(path);
        return record ? content.read(record) : null;
      });
    } catch (err) {
      // Only the pictures are lost: no reason to go without the portal.
      console.warn(`[game] no car pictures: ${err instanceof Error ? err.message : err}`);
    }
  } finally {
    content.close();
  }

  const files: PackFile[] = [
    { path: COHTML, data: concat(stockCohtml, new TextEncoder().encode(BOOT)) },
    { path: MENU, data: new TextEncoder().encode(withMenuTag(stockMenu)) },
    ...Object.entries(UI_FILES).map(([name, text]) => ({
      path: `uiresources\\dailyportal\\${name}`,
      data: new TextEncoder().encode(text),
    })),
    { path: CARS, data: new TextEncoder().encode(`window.__dailyPortalCars = ${JSON.stringify(cars)};\n`) },
  ];

  const others = existsSync(modsDir)
    ? readdirSync(modsDir).filter((f) => f.toLowerCase().endsWith(".kspkg") && f !== PACKAGE_NAME)
    : [];
  const order = modOrder([...others, PACKAGE_NAME]);
  const ourIndex = 1 + order.indexOf(PACKAGE_NAME);
  const otherHashes = new Map(
    others.map((name) => {
      const reader = new PackageReader(join(modsDir, name));
      const hashes = BigUint64Array.from(reader.entries.map((e) => e.hash));
      reader.close();
      return [name, hashes] as const;
    }),
  );

  const targets = [pathHash(COHTML), pathHash(MENU)];
  // Salted layouts: each try changes both the number of padding records and their names,
  // which gives independent draws rather than one slowly shifting layout.
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    const padding = 1 + ((attempt * 7919) % 48);
    const input: PackInput = {
      files,
      dirs: Array.from({ length: padding }, (_, i) => `${PAD_PARENT}\\${attempt.toString(36)}-${i.toString(36)}`),
    };
    const packages = [
      contentHashes,
      ...order.map((name) =>
        name === PACKAGE_NAME ? packageHashes(input) : (otherHashes.get(name) as BigUint64Array),
      ),
    ];
    const owners = resolve(packages, targets);
    if (targets.every((t) => owners.get(t) === ourIndex)) {
      return { bytes: pack(input), padding, ourIndex, otherMods: others };
    }
  }
  throw new Error(`no layout in ${MAX_TRIES} tries makes both overrides win`);
}

/** The stock menu page with our script added at the end of <head>; refuses a page it does not recognise. */
export function withMenuTag(html: string): string {
  const at = html.indexOf("</head>");
  if (at < 0 || !html.includes("js/cohtml.js")) throw new Error("menu.html no longer looks like the page we know");
  const tag = `    <script src='dailyportal/portal.js' data-page='menu.html' data-via='menu.html'></script>\n`;
  return html.slice(0, at) + tag + html.slice(at);
}

export function installPackage(modsDir: string, bytes: Uint8Array): string {
  const file = join(modsDir, PACKAGE_NAME);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
  return file;
}

export function uninstallPackage(modsDir: string): boolean {
  const file = join(modsDir, PACKAGE_NAME);
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
