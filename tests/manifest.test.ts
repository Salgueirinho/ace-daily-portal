import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import pkg from "../package.json";
import manifest from "../src/ui/ingame/app.json";
import { APP_FILES } from "../src/server/assets.ts";
import { SOURCES } from "../src/scripts/build-app-loader.ts";

// The in-game app is registered in three places: app.json, assets.ts and the build
// script's SOURCES map. Missing one makes the installed copy or the exe silently
// incomplete, so keep them in lockstep here.

const manifestFiles = (manifest as { files?: string[] }).files ?? [];
const listed = [...manifest.styles, ...manifest.scripts, ...manifestFiles];

describe("in-game app manifest", () => {
  test("every app.json entry has a source and an installed file", () => {
    expect(listed.length).toBeGreaterThan(0);

    for (const file of listed) {
      expect(file).not.toMatch(/[\\/]/); // the loader rejects path separators
      expect(file).toMatch(/\.[a-z0-9]+$/i);

      expect(SOURCES[file], `${file} has no build source`).toBeDefined();
      expect(existsSync(SOURCES[file]), `${file} source is missing`).toBe(true);

      expect(APP_FILES[file], `${file} is not installed`).toBeDefined();
      expect(existsSync(APP_FILES[file]), `${file} install source is missing`).toBe(true);
    }
  });

  test("app.json itself is installed", () => {
    expect(APP_FILES["app.json"]).toBeDefined();
    expect(existsSync(APP_FILES["app.json"])).toBe(true);
  });

  test("the installer's reported version matches package.json", () => {
    // installApp() prints app.json's version; package.json is the release version.
    expect(manifest.version).toBe(pkg.version);
  });
});
