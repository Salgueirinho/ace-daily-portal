import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ACE_APP_ID,
  aceSavedGamesCandidates,
  parseLibraryFolders,
  registeredGameDir,
  registeredSteamDirs,
  steamRoots,
} from "../src/server/discovery.ts";
import { dataDirPath } from "../src/server/paths.ts";
import { registryText } from "../src/server/windows-registry.ts";

const compatdata = (library: string) =>
  join(library, "steamapps", "compatdata", ACE_APP_ID, "pfx", "drive_c", "users", "steamuser", "Saved Games", "ACE");

describe("aceSavedGamesCandidates", () => {
  test("ACE_SAVED_GAMES_DIR wins outright", () => {
    expect(aceSavedGamesCandidates("linux", { ACE_SAVED_GAMES_DIR: "/tmp/ace" }, ["/steam"])).toEqual(["/tmp/ace"]);
  });

  const moved = (hive: string, key: string, name: string) =>
    hive === "HKCU" && key.endsWith("\\User Shell Folders") && name === "{4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4}"
      ? "I:\\JMC\\Parties enregistrées"
      : null;

  test("Windows looks under USERPROFILE when Saved Games was not moved", () => {
    const candidates = aceSavedGamesCandidates("win32", { USERPROFILE: "C:\\Users\\me" }, [], () => null);
    expect(candidates[0]).toBe(join("C:\\Users\\me", "Saved Games", "ACE"));
  });

  test("Windows looks where Saved Games was moved to, then under USERPROFILE", () => {
    const candidates = aceSavedGamesCandidates("win32", { USERPROFILE: "C:\\Users\\me" }, [], moved);
    expect(candidates.slice(0, 2)).toEqual([
      join("I:\\JMC\\Parties enregistrées", "ACE"),
      join("C:\\Users\\me", "Saved Games", "ACE"),
    ]);
  });

  test("ACE_SAVED_GAMES_DIR wins over a moved Saved Games", () => {
    expect(aceSavedGamesCandidates("win32", { ACE_SAVED_GAMES_DIR: "D:\\ACE" }, [], moved)).toEqual(["D:\\ACE"]);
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

describe("Steam outside its usual folder", () => {
  const registry: Record<string, string> = {
    "HKCU Software\\Valve\\Steam SteamPath": "d:/jeux vidéo/steam",
    "HKLM SOFTWARE\\WOW6432Node\\Valve\\Steam InstallPath": "D:\\Jeux vidéo\\Steam",
    [`HKLM SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App ${ACE_APP_ID} InstallLocation`]:
      "E:\\Games\\steamapps\\common\\Assetto Corsa EVO",
  };
  const read = (hive: string, key: string, name: string) => registry[`${hive} ${key} ${name}`] ?? null;

  test("is found where the registry says", () => {
    expect(registeredSteamDirs(read)).toEqual(["d:\\jeux vidéo\\steam", "D:\\Jeux vidéo\\Steam"]);
    expect(registeredGameDir(read)).toBe("E:\\Games\\steamapps\\common\\Assetto Corsa EVO");
  });

  test("a PC without those entries falls back to the usual folders", () => {
    expect(registeredSteamDirs(() => null)).toEqual([]);
    expect(registeredGameDir(() => null)).toBeNull();
  });

  test.if(process.platform === "win32")("reads a real registry value, and null for a missing one", () => {
    const key = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
    expect(registryText("HKLM", key, "SystemRoot")?.toLowerCase()).toBe(process.env.SystemRoot?.toLowerCase());
    expect(registryText("HKLM", key, "ACE Daily Portal")).toBeNull();
  });
});
