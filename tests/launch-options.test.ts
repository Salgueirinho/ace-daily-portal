import { describe, expect, test } from "bun:test";
import {
  cmdQuote,
  linuxLaunchOption,
  linuxWrapper,
  posixQuote,
  windowsLaunchOption,
  wrapperPath,
} from "../src/server/launch-options.ts";

describe("quoting", () => {
  test("posixQuote survives spaces and single quotes", () => {
    expect(posixQuote("/home/me/ACE Daily Portal")).toBe("'/home/me/ACE Daily Portal'");
    expect(posixQuote("/home/me/it's")).toBe("'/home/me/it'\\''s'");
  });

  test("cmdQuote drops an unrepresentable quote", () => {
    expect(cmdQuote("C:\\Program Files\\DailyPortal.exe")).toBe('"C:\\Program Files\\DailyPortal.exe"');
    expect(cmdQuote('C:\\a"b')).toBe('"C:\\ab"');
  });
});

describe("Windows launch option", () => {
  test("starts the companion minimized, then the game", () => {
    const line = windowsLaunchOption({
      command: ["C:\\Users\\me\\Downloads\\DailyPortal.exe", "--steam"],
    });
    expect(line).toBe(
      'cmd /c start "" /min "C:\\Users\\me\\Downloads\\DailyPortal.exe" "--steam" && %command%'
    );
  });

  test("carries a non-default port and save folder", () => {
    const line = windowsLaunchOption({
      command: ["C:\\DailyPortal.exe", "--steam"],
      port: 43000,
      savedGamesDir: "D:\\Saved Games\\ACE",
    });
    expect(line).toContain('set "ACE_DAILY_PORTAL_PORT=43000" && set "ACE_SAVED_GAMES_DIR=D:\\Saved Games\\ACE" &&');
    expect(line.endsWith("%command%")).toBe(true);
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
      "ACE_SAVED_GAMES_DIR='/home/me/Saved Games/ACE' nohup '/usr/bin/bun' '/home/me/ace/src/server/main.ts' '--steam' >/dev/null 2>&1 &"
    );
    expect(script).toContain('exec "$@"');
  });

  test("the launch option points at the wrapper and keeps %command%", () => {
    const path = wrapperPath("/home/me/.local/share/ACE Daily Portal");
    expect(path).toBe("/home/me/.local/share/ACE Daily Portal/steam-launch.sh");
    expect(linuxLaunchOption(path)).toBe("'/home/me/.local/share/ACE Daily Portal/steam-launch.sh' %command%");
  });
});
