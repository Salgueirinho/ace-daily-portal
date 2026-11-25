import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ACE_APP_ID, aceSavedGamesCandidates, parseLibraryFolders, steamRoots } from "../src/server/discovery.ts";
import { dataDirPath } from "../src/server/paths.ts";

const compatdata = (library: string) =>
  join(library, "steamapps", "compatdata", ACE_APP_ID, "pfx", "drive_c", "users", "steamuser", "Saved Games", "ACE");

describe("aceSavedGamesCandidates", () => {
  test("ACE_SAVED_GAMES_DIR wins outright", () => {
    expect(aceSavedGamesCandidates("linux", { ACE_SAVED_GAMES_DIR: "/tmp/ace" }, ["/steam"])).toEqual(["/tmp/ace"]);
  });

  test("Windows looks under USERPROFILE first", () => {
    const candidates = aceSavedGamesCandidates("win32", { USERPROFILE: "C:\\Users\\me" }, []);
    expect(candidates[0]).toBe(join("C:\\Users\\me", "Saved Games", "ACE"));
  });

  test("Linux looks in every Steam library's Proton prefix before the home folder", () => {
    const candidates = aceSavedGamesCandidates("linux", { HOME: "/home/me" }, ["/steam", "/games/SteamLibrary"]);

    expect(candidates.slice(0, 2)).toEqual([compatdata("/steam"), compatdata("/games/SteamLibrary")]);
    expect(candidates.at(-1)).toBe(join("/home/me", "Saved Games", "ACE"));
  });

  test("duplicates are removed", () => {
    const candidates = aceSavedGamesCandidates("linux", { HOME: "/home/me" }, ["/steam", "/steam"]);
    expect(new Set(candidates).size).toBe(candidates.length);
  });
});

describe("dataDirPath", () => {
  test("uses the platform's per-user data folder for a packaged build", () => {
    expect(dataDirPath("linux", { HOME: "/home/me" }, true)).toBe(
      join("/home/me", ".local", "share", "ACE Daily Portal"),
    );
    expect(dataDirPath("linux", { HOME: "/home/me", XDG_DATA_HOME: "/data" }, true)).toBe(
      join("/data", "ACE Daily Portal"),
    );
    expect(dataDirPath("darwin", { HOME: "/Users/me" }, true)).toBe(
      join("/Users/me", "Library", "Application Support", "ACE Daily Portal"),
    );
    expect(dataDirPath("win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, true)).toBe(
      join("C:\\Users\\me\\AppData\\Local", "ACE Daily Portal"),
    );
  });

  test("a source checkout stays beside the code, and the override wins", () => {
    expect(dataDirPath("linux", {}, false).endsWith(join("src", "server", "data"))).toBe(true);
    expect(dataDirPath("linux", { ACE_DAILY_PORTAL_DATA: "/tmp/dp" }, true)).toBe("/tmp/dp");
  });
});

describe("parseLibraryFolders", () => {
  test("reads escaped Windows paths and plain Linux paths", () => {
    const vdf = String.raw`"libraryfolders"
      {
        "0" { "path" "C:\\Program Files (x86)\\Steam" }
        "1" { "path" "/mnt/games/SteamLibrary" }
        "2" { "path" "D:\\SteamLibrary" }
      }`;

    expect(parseLibraryFolders(vdf)).toEqual([
      "C:\\Program Files (x86)\\Steam",
      "/mnt/games/SteamLibrary",
      "D:\\SteamLibrary",
    ]);
  });

  test("ignores other keys", () => {
    expect(parseLibraryFolders('"path" "/only" "apps" { "3058630" "123" }')).toEqual(["/only"]);
  });
});

describe("steamRoots", () => {
  test("Windows checks Program Files and LOCALAPPDATA", () => {
    const roots = steamRoots("win32", {
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    });

    expect(roots).toContain(join("C:\\Program Files (x86)", "Steam"));
    expect(roots).toContain(join("C:\\Program Files", "Steam"));
  });

  test("Linux checks native, Flatpak and Snap locations", () => {
    const roots = steamRoots("linux", { HOME: "/home/me" });

    expect(roots).toContain(join("/home/me", ".steam", "steam"));
    expect(roots).toContain(join("/home/me", ".local", "share", "Steam"));
    expect(roots).toContain(join("/home/me", ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"));
  });
});
