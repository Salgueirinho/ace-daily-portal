import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  desktopEntry,
  disableStartup,
  enableStartup,
  launchAgentPlist,
  quoteDesktopArgument,
  quoteWindowsArgument,
  startupEntry,
  startupPlatform,
  startupStatus,
  windowsShortcutScript,
} from "../src/server/startup.ts";
import { trayEnabled, trayScript } from "../src/server/tray.ts";

const HOME = join(tmpdir(), "dp-startup-home");
const ENV = { APPDATA: join(HOME, "roaming"), XDG_CONFIG_HOME: join(HOME, "config") };

describe("launch-at-login entries", () => {
  test("maps platforms to entry files", () => {
    expect(startupPlatform("win32")).toBe("windows");
    expect(startupPlatform("darwin")).toBe("macos");
    expect(startupPlatform("linux")).toBe("linux");
    expect(startupPlatform("freebsd" as NodeJS.Platform)).toBe("unsupported");

    expect(startupEntry("win32", ENV, HOME)!.path).toBe(
      join(ENV.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "ACE Daily Portal.lnk"),
    );
    expect(startupEntry("darwin", ENV, HOME)!.path).toBe(
      join(HOME, "Library", "LaunchAgents", "gg.acevo.dailyportal.plist"),
    );
    expect(startupEntry("linux", ENV, HOME)!.path).toBe(
      join(ENV.XDG_CONFIG_HOME, "autostart", "ace-daily-portal.desktop"),
    );
    expect(startupEntry("freebsd" as NodeJS.Platform, ENV, HOME)).toBeNull();
  });

  test("falls back to the home directory when a variable is missing", () => {
    expect(startupEntry("linux", {}, HOME)!.path).toBe(join(HOME, ".config", "autostart", "ace-daily-portal.desktop"));
    expect(startupEntry("win32", {}, HOME)!.path).toContain(join("AppData", "Roaming", "Microsoft", "Windows"));
  });

  test("writes a desktop entry with a quoted Exec line", () => {
    const target = { program: "/opt/ACE Daily Portal/DailyPortal", args: ["--flag", "a b"] };
    const entry = desktopEntry(target);
    expect(entry).toContain("Type=Application");
    expect(entry).toContain('Exec="/opt/ACE Daily Portal/DailyPortal" --flag "a b"');
    expect(entry).toContain("Terminal=true");
    expect(desktopEntry(target, false)).toContain("Terminal=false");
    expect(quoteDesktopArgument("plain")).toBe("plain");
    expect(quoteDesktopArgument("a$b")).toBe('"a\\$b"');
  });

  test("writes a LaunchAgent plist that runs at load", () => {
    const plist = launchAgentPlist({ program: "/Applications/DailyPortal", args: [] });
    expect(plist).toContain("<key>RunAtLoad</key>");
    expect(plist).toContain("<string>/Applications/DailyPortal</string>");
    expect(launchAgentPlist({ program: "/b&b", args: [] })).toContain("<string>/b&amp;b</string>");
  });

  test("builds a minimized Windows shortcut, with arguments only when needed", () => {
    const script = windowsShortcutScript("C:\\Startup\\ACE Daily Portal.lnk", {
      program: "C:\\Apps\\DailyPortal.exe",
      args: [],
    });
    expect(script).toContain("C:\\Startup\\ACE Daily Portal.lnk");
    expect(script).toContain("$shortcut.TargetPath = 'C:\\Apps\\DailyPortal.exe'");
    expect(script).toContain("$shortcut.WindowStyle = 7");
    expect(script).not.toContain("$shortcut.Arguments");

    const source = windowsShortcutScript("link", { program: "bun.exe", args: ["C:\\My Repo\\src\\server\\main.ts"] });
    expect(source).toContain("$shortcut.Arguments = '\"C:\\My Repo\\src\\server\\main.ts\"'");

    expect(quoteWindowsArgument("simple")).toBe("simple");
    expect(quoteWindowsArgument("two words")).toBe('"two words"');
    expect(quoteWindowsArgument('a"b')).toBe('"a\\"b"');
    expect(windowsShortcutScript("it's.lnk", { program: "x", args: [] })).toContain("'it''s.lnk'");
  });

  test("enables and disables the entry idempotently", () => {
    const home = mkdtempSync(join(tmpdir(), "dp-startup-"));
    const env = { XDG_CONFIG_HOME: join(home, "config") };
    const target = { program: "/usr/bin/bun", args: [join(home, "main.ts")] };
    try {
      expect(startupStatus("linux", env, home).enabled).toBe(false);

      const enabled = enableStartup("linux", env, home, target);
      expect(enabled.ok).toBe(true);
      expect(existsSync(enabled.path!)).toBe(true);
      expect(readFileSync(enabled.path!, "utf-8")).toContain(`Exec=${desktopCommand(target)}`);
      expect(startupStatus("linux", env, home).enabled).toBe(true);

      // Enabling twice just rewrites the same file.
      expect(enableStartup("linux", env, home, target).ok).toBe(true);

      const removed = disableStartup("linux", env, home);
      expect(removed.ok).toBe(true);
      expect(existsSync(removed.path!)).toBe(false);
      expect(startupStatus("linux", env, home).enabled).toBe(false);
      expect(disableStartup("linux", env, home).ok).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.if(process.platform === "win32")(
    "writes a real shortcut on Windows, and reports a readable error",
    () => {
      const home = mkdtempSync(join(tmpdir(), "dp-startup-ção-"));
      const env = { APPDATA: home };
      const target = { program: process.execPath, args: [join(home, "my main.ts"), "--login"] };
      try {
        const enabled = enableStartup("win32", env, home, target);
        expect(enabled).toEqual({ ok: true, path: startupEntry("win32", env, home)!.path });
        expect(existsSync(enabled.path!)).toBe(true);
        expect(startupStatus("win32", env, home).enabled).toBe(true);
        expect(disableStartup("win32", env, home).ok).toBe(true);
        expect(existsSync(enabled.path!)).toBe(false);

        // A folder where the shortcut should go: saving fails with the message, not CLIXML.
        mkdirSync(enabled.path!);
        const failed = enableStartup("win32", env, home, target);
        expect(failed.ok).toBe(false);
        expect(failed.error).not.toContain("CLIXML");
        expect(failed.error!.length).toBeGreaterThan(10);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test("reports unsupported platforms without writing anything", () => {
    const result = enableStartup("freebsd" as NodeJS.Platform, {}, HOME);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not supported");
    expect(startupStatus("freebsd" as NodeJS.Platform, {}, HOME).supported).toBe(false);
  });
});

function desktopCommand(target: { program: string; args: string[] }): string {
  return [target.program, ...target.args].map(quoteDesktopArgument).join(" ");
}

describe("tray", () => {
  test("is Windows-only and honours the env switch", () => {
    expect(trayEnabled("linux", {}, true)).toBe(false);
    expect(trayEnabled("darwin", {}, true)).toBe(false);
    expect(trayEnabled("win32", {}, false)).toBe(false);
    expect(trayEnabled("win32", { ACE_DAILY_PORTAL_TRAY: "on" }, false)).toBe(true);
    expect(trayEnabled("win32", {}, true)).toBe(true);
    expect(trayEnabled("win32", { ACE_DAILY_PORTAL_TRAY: "off" }, true)).toBe(false);
  });

  test("has the menu the companion handles", () => {
    const script = trayScript();
    expect(script).toContain("Send-Action 'settings'");
    for (const label of ["Open portal", "Settings", "Check for updates", "Update automatically", "Quit"]) {
      expect(script).toContain(`$menu.Items.Add('${label}')`);
    }
    expect(script).toContain("Send-Action 'open'");
    expect(script).toContain("Send-Action 'update'");
    expect(script).toContain("Send-Action 'quit'");
    expect(script).toContain("Send-Action 'auto-update on'");
    expect(script).toContain("Send-Action 'auto-update off'");
    expect(script).toContain("System.Windows.Forms.NotifyIcon");
    expect(script).toContain("Application]::Run");
  });

  test("the automatic-update checkbox starts from the saved setting", () => {
    expect(trayScript(undefined, true)).toContain("$auto.Checked = $true");
    expect(trayScript(undefined, false)).toContain("$auto.Checked = $false");
  });

  test("shows the exe's icon, with a fallback", () => {
    const script = trayScript(1, true, "C:\\Users\\O'Neil\\DailyPortal.exe");
    expect(script).toContain("ExtractAssociatedIcon('C:\\Users\\O''Neil\\DailyPortal.exe')");
    expect(script).toContain("catch { $notify.Icon = [System.Drawing.SystemIcons]::Application }");
  });

  test("never hides the console it shares with the companion", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "server", "tray.ts"), "utf-8");
    expect(source).not.toContain('"-WindowStyle"');
    expect(source).toContain("windowsHide: true");
  });

  test("watches the companion process when given its id", () => {
    const script = trayScript(4242);
    expect(script).toContain("[System.Diagnostics.Process]::GetProcessById(4242)");
    expect(script).toContain("$watch.Start()");
    expect(trayScript()).not.toContain("GetProcessById");
  });
});
