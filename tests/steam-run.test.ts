import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companionDecision, parseSteamRun, runCommand } from "../src/server/steam-run.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const US = '"C:\\Users\\me\\ACE Daily Portal\\DailyPortal.exe" --steam-run ';
const GAME = '"C:\\Steam\\Assetto Corsa EVO\\AssettoCorsaEVO.exe" -x "a b"';

describe("parseSteamRun", () => {
  test("keeps what Steam passed, character for character", () => {
    expect(parseSteamRun(US + GAME)).toEqual({
      program: "C:\\Steam\\Assetto Corsa EVO\\AssettoCorsaEVO.exe",
      rest: '-x "a b"',
      env: {},
    });
    expect(parseSteamRun(`${US}"C:\\Vita\\VitaCorsa.Starter.exe" ${GAME}`)).toEqual({
      program: "C:\\Vita\\VitaCorsa.Starter.exe",
      rest: GAME,
      env: {},
    });
    expect(parseSteamRun(`${US}cmd /c "x & y" ^ > z %A%`)?.rest).toBe('/c "x & y" ^ > z %A%');
    expect(parseSteamRun(`${US}  "C:\\g.exe"   `)).toEqual({ program: "C:\\g.exe", rest: "", env: {} });
  });

  test("a --steam-run inside the game's own arguments stays there", () => {
    expect(parseSteamRun(`${US}"C:\\g.exe" --steam-run --env=ACE_DAILY_PORTAL_PORT=1`)).toEqual({
      program: "C:\\g.exe",
      rest: "--steam-run --env=ACE_DAILY_PORTAL_PORT=1",
      env: {},
    });
  });

  test("takes only the settings it knows", () => {
    const line =
      '"C:\\DailyPortal.exe" "--env=ACE_SAVED_GAMES_DIR=D:\\My Saves" --env=PATH=evil --steam-run "C:\\g.exe"';
    expect(parseSteamRun(line)?.env).toEqual({ ACE_SAVED_GAMES_DIR: "D:\\My Saves" });
  });

  test("finds an unquoted program with spaces like Windows does", () => {
    const exists = (path: string) => path === "C:\\My Tools\\run me.exe";
    expect(parseSteamRun(`${US}C:\\My Tools\\run me.exe ${GAME}`, exists)).toEqual({
      program: "C:\\My Tools\\run me.exe",
      rest: GAME,
      env: {},
    });
    expect(parseSteamRun(`${US}cmd /c x`, () => false)?.program).toBe("cmd");
  });

  test("nothing to run is null", () => {
    for (const line of ["", '"C:\\DailyPortal.exe"', US, '"C:\\DailyPortal.exe" --steam']) {
      expect(parseSteamRun(line)).toBeNull();
    }
  });
});

describe.if(process.platform === "win32")("runCommand", () => {
  const dir = () => {
    const path = mkdtempSync(join(tmpdir(), "dp run & ção-"));
    dirs.push(path);
    return path;
  };

  test("passes arguments and the folder through, and returns the exit code", async () => {
    const at = dir();
    const script = join(at, "game.ts");
    const out = join(at, "out.json");
    writeFileSync(
      script,
      `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() })); process.exit(42);`,
    );
    const rest = `"${script}" -x "a b" "q\\"uote" %PATH% & ^ > "ção"`;
    expect(await runCommand({ program: process.execPath, rest, env: {} })).toBe(42);
    expect(JSON.parse(readFileSync(out, "utf-8"))).toEqual({
      argv: ["-x", "a b", 'q"uote', "%PATH%", "&", "^", ">", "ção"],
      cwd: process.cwd(),
    });
  }, 20_000);

  test("runs a batch file", async () => {
    const at = dir();
    const batch = join(at, "start game.cmd");
    writeFileSync(batch, '@echo off\r\necho %~1> "%~dp0ran.txt"\r\nexit /b 5\r\n');
    expect(await runCommand({ program: batch, rest: '"one two"', env: {} })).toBe(5);
    expect(existsSync(join(at, "ran.txt"))).toBe(true);
    expect(readFileSync(join(at, "ran.txt"), "utf-8")).toContain("one two");
  }, 20_000);

  test("a missing program is an error, not a hang", async () => {
    await expect(runCommand({ program: "C:\\no such\\game.exe", rest: "", env: {} })).rejects.toThrow();
  });
});

test("companionDecision honours Start with game and an already running companion", () => {
  expect(companionDecision(false, false)).toBe("off");
  expect(companionDecision(false, true)).toBe("off");
  expect(companionDecision(true, true)).toBe("reuse");
  expect(companionDecision(true, false)).toBe("start");
});
