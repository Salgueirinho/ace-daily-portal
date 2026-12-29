import { describe, expect, test } from "bun:test";
import {
  addToLaunchOptions,
  launchOptionEnv,
  linuxLaunchOption,
  linuxWrapper,
  posixQuote,
  removeFromLaunchOptions,
  windowsLaunchOption,
  windowsQuote,
  wrapperPath,
} from "../src/server/launch-options.ts";
import { parseSteamRun } from "../src/server/steam-run.ts";

describe("quoting", () => {
  test("posixQuote survives spaces and single quotes", () => {
    expect(posixQuote("/home/me/ACE Daily Portal")).toBe("'/home/me/ACE Daily Portal'");
    expect(posixQuote("/home/me/it's")).toBe("'/home/me/it'\\''s'");
  });

  test("windowsQuote drops an unrepresentable quote", () => {
    expect(windowsQuote("C:\\Program Files\\DailyPortal.exe")).toBe('"C:\\Program Files\\DailyPortal.exe"');
    expect(windowsQuote('C:\\a"b')).toBe('"C:\\ab"');
  });
});

describe("Windows launch option", () => {
  test("starts the companion and the game without a shell", () => {
    const line = windowsLaunchOption({
      command: ["C:\\Users\\me\\Downloads\\DailyPortal.exe", "--steam"],
    });
    expect(line).toBe('"C:\\Users\\me\\Downloads\\DailyPortal.exe" --steam-run %command%');
  });

  test("carries a non-default port and save folder", () => {
    const line = windowsLaunchOption({
      command: ["C:\\DailyPortal.exe", "--steam"],
      port: 43000,
      savedGamesDir: "D:\\Saved Games\\ACE\\",
    });
    expect(line).toBe(
      '"C:\\DailyPortal.exe" "--env=ACE_DAILY_PORTAL_PORT=43000" "--env=ACE_SAVED_GAMES_DIR=D:\\Saved Games\\ACE" --steam-run %command%',
    );
    expect(parseSteamRun(line.replace("%command%", '"C:\\g\\game.exe" -x'))).toEqual({
      program: "C:\\g\\game.exe",
      rest: "-x",
      env: { ACE_DAILY_PORTAL_PORT: "43000", ACE_SAVED_GAMES_DIR: "D:\\Saved Games\\ACE" },
    });
  });
});

describe("adding to existing Windows launch options", () => {
  const context = { command: ["C:\\Data\\DailyPortal.exe", "--steam"] };
  const prefix = '"C:\\Data\\DailyPortal.exe" --steam-run ';
  const vita = '"C:\\Users\\me\\AppData\\Local\\Programs\\VitaCorsa\\VitaCorsa.Starter.exe" %command%';
  const add = (existing: string) => {
    const result = addToLaunchOptions(existing, context);
    return result.ok ? result.value : `refused: ${result.reason}`;
  };

  test("keeps another starter exactly as it was", () => {
    expect(add(vita)).toBe(prefix + vita);
    expect(removeFromLaunchOptions(add(vita))).toBe(vita);
  });

  test("empty options and plain game arguments", () => {
    expect(add("")).toBe(`${prefix}%command%`);
    expect(add("  ")).toBe(`${prefix}%command%`);
    expect(add("-novid -x 1")).toBe(`${prefix}%command% -novid -x 1`);
    expect(add("%command% -novid")).toBe(`${prefix}%command% -novid`);
    expect(removeFromLaunchOptions(add(""))).toBe("");
  });

  test("is idempotent and replaces only its own part", () => {
    const once = add(vita);
    expect(add(once)).toBe(once);
    for (const old of [
      'cmd /c start "" /min "C:\\Users\\me\\Downloads\\DailyPortal.exe" --steam && ',
      'cmd /c start "" /min "C:\\b\\bun.exe" "C:\\r\\src\\server\\main.ts" "--steam" & ',
      '"C:\\Old place\\DailyPortal.exe" --steam-run ',
      '"C:\\b\\bun.exe" "C:\\r\\src\\server\\entry.ts" --steam-run ',
      'cmd /c start "" /min "C:\\Data\\DailyPortal.exe" "--steam" & ',
      'cmd /c set "ACE_DAILY_PORTAL_PORT=43000" && start "" /min "D:\\DailyPortal (1).exe" "--steam" & ',
    ]) {
      expect(add(old + vita)).toBe(prefix + vita);
      expect(removeFromLaunchOptions(old + vita)).toBe(vita);
    }
  });

  test("keeps lines a shell would have read differently", () => {
    for (const line of [
      'cmd /c start "" "C:\\Other\\tool.exe" & %command%',
      '"C:\\Windows\\System32\\cmd.exe" /c x.bat %command%',
      "tool.exe > log.txt %command%",
      "%USERPROFILE%\\tool.exe %command%",
      '"C:\\A & B (x86)\\t.exe" %command%',
    ]) {
      expect(add(line)).toBe(prefix + line);
      expect(removeFromLaunchOptions(add(line))).toBe(line);
      expect(removeFromLaunchOptions(line)).toBeNull();
    }
  });

  test("refuses lines that are not one command", () => {
    for (const line of ['"C:\\tool.exe %command%', "%command% %command%", "a\nb %command%"]) {
      expect(add(line)).toStartWith("refused: ");
      expect(removeFromLaunchOptions(line)).toBeNull();
    }
  });

  test("someone else's --steam-run is not ours", () => {
    const other = '"C:\\Other\\wrapper.exe" --steam-run %command%';
    expect(removeFromLaunchOptions(other)).toBeNull();
    expect(add(other)).toBe(prefix + other);
  });
});

describe("Linux wrapper", () => {
  const context = {
    command: ["/usr/bin/bun", "/home/me/ace/src/server/main.ts", "--steam"],
    savedGamesDir: "/home/me/Saved Games/ACE",
  };

  test("starts the companion detached and hands over", () => {
    const script = linuxWrapper(context);
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toContain(
      "ACE_SAVED_GAMES_DIR='/home/me/Saved Games/ACE' nohup '/usr/bin/bun' '/home/me/ace/src/server/main.ts' '--steam' >/dev/null 2>&1 &",
    );
    expect(script).toContain('exec "$@"');
  });

  test("the launch option points at the wrapper and keeps %command%", () => {
    const path = wrapperPath("/home/me/.local/share/ACE Daily Portal");
    expect(path).toBe("/home/me/.local/share/ACE Daily Portal/steam-launch.sh");
    expect(linuxLaunchOption(path)).toBe("'/home/me/.local/share/ACE Daily Portal/steam-launch.sh' %command%");
  });
});

describe("launchOptionEnv", () => {
  test("reads back the port and save folder the companion is started with", () => {
    const line = windowsLaunchOption({
      command: ["C:\\DP\\DailyPortal.exe"],
      port: 5000,
      savedGamesDir: "D:\\My Saves\\ACE",
    });
    const env = { ACE_DAILY_PORTAL_PORT: "5000", ACE_SAVED_GAMES_DIR: "D:\\My Saves\\ACE" };
    expect(launchOptionEnv(line)).toEqual(env);
    expect(launchOptionEnv(`${line} -novid`)).toEqual(env);
  });

  test("is empty without settings, and null when the companion is not there", () => {
    expect(launchOptionEnv(windowsLaunchOption({ command: ["C:\\DP\\DailyPortal.exe"] }))).toEqual({});
    expect(launchOptionEnv("")).toBeNull();
    expect(launchOptionEnv('"C:\\Other.exe" "--env=ACE_DAILY_PORTAL_PORT=1" --steam-run %command%')).toBeNull();
  });
});
