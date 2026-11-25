/**
 * Optional launch-at-login for the companion.
 *
 * Windows gets a shortcut in the Startup folder (minimized window, so the console does not
 * steal focus), macOS a LaunchAgent plist and Linux a freedesktop autostart entry. A source
 * checkout works too: the entry re-runs Bun on this checkout's `main.ts`.
 *
 * The Windows exe is copied to its fixed place first (installed-exe.ts), so the download can
 * move or go away. A checkout or Linux binary that moves needs `startup on` again.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { companionExe } from "./installed-exe.ts";
import { IS_COMPILED } from "./paths.ts";

export type StartupPlatform = "windows" | "macos" | "linux" | "unsupported";

export interface LaunchTarget {
  program: string;
  args: string[];
}

export interface StartupEntry {
  platform: StartupPlatform;
  /** File to create (or delete) to enable launch-at-login. */
  path: string;
}

export interface StartupStatus {
  supported: boolean;
  enabled: boolean;
  platform: StartupPlatform;
  path: string | null;
  target: LaunchTarget;
}

export interface StartupResult {
  ok: boolean;
  path: string | null;
  error?: string;
}

export const STARTUP_LABEL = "ACE Daily Portal";

export function startupPlatform(platform: NodeJS.Platform = process.platform): StartupPlatform {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  return "unsupported";
}

/** What launch-at-login runs: the packaged exe itself, or Bun plus this checkout's main.ts. */
export function launchTarget(): LaunchTarget {
  // `--login` tells main.ts it was started by the startup entry, so a failure must not wait
  // for an invisible "press Enter" in a minimized window.
  return IS_COMPILED
    ? { program: companionExe(), args: ["--login"] }
    : { program: process.execPath, args: [join(import.meta.dir, "entry.ts"), "--login"] };
}

/** The entry file for a platform, or null when launch-at-login is not supported. */
export function startupEntry(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): StartupEntry | null {
  const kind = startupPlatform(platform);
  if (kind === "windows") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    return {
      platform: kind,
      path: join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${STARTUP_LABEL}.lnk`),
    };
  }
  if (kind === "macos") {
    return { platform: kind, path: join(home, "Library", "LaunchAgents", "gg.acevo.dailyportal.plist") };
  }
  if (kind === "linux") {
    const config = env.XDG_CONFIG_HOME || join(home, ".config");
    return { platform: kind, path: join(config, "autostart", "ace-daily-portal.desktop") };
  }
  return null;
}

function powershellString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Quote one argument for a Windows shortcut's `Arguments` property (CRT rules). */
export function quoteWindowsArgument(value: string): string {
  if (value !== "" && !/[\s"]/.test(value)) return value;
  const escaped = value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

/** PowerShell that writes the Startup-folder .lnk. Exported for tests. */
export function windowsShortcutScript(linkPath: string, target: LaunchTarget): string {
  const lines = [
    '$ErrorActionPreference = "Stop"',
    "$shell = New-Object -ComObject WScript.Shell",
    `$shortcut = $shell.CreateShortcut(${powershellString(linkPath)})`,
    `$shortcut.TargetPath = ${powershellString(target.program)}`,
    `$shortcut.WorkingDirectory = ${powershellString(dirname(target.program))}`,
    `$shortcut.Description = ${powershellString(`${STARTUP_LABEL} companion`)}`,
  ];
  if (target.args.length) {
    const args = target.args.map(quoteWindowsArgument).join(" ");
    lines.push(`$shortcut.Arguments = ${powershellString(args)}`);
  }
  // 7 = minimized: the companion starts quietly in the taskbar.
  lines.push("$shortcut.WindowStyle = 7", "$shortcut.Save()");
  return lines.join("\n");
}

function xml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** macOS LaunchAgent plist. Exported for tests. */
export function launchAgentPlist(target: LaunchTarget): string {
  const args = [target.program, ...target.args].map((arg) => `    <string>${xml(arg)}</string>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    "  <string>gg.acevo.dailyportal</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <false/>",
    "  <key>ProcessType</key>",
    "  <string>Interactive</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** Quote one Exec= argument the freedesktop way. */
export function quoteDesktopArgument(value: string): string {
  if (value !== "" && !/[\s"'\\><~|&;$*?#()`]/.test(value)) return value;
  return `"${value.replace(/(["`$\\])/g, "\\$1")}"`;
}

/** Linux autostart entry. Exported for tests. */
export function desktopEntry(target: LaunchTarget, terminal = true): string {
  const command = [target.program, ...target.args].map(quoteDesktopArgument).join(" ");
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${STARTUP_LABEL}`,
    "Comment=acevo.gg daily races inside Assetto Corsa EVO",
    `Exec=${command}`,
    `Terminal=${terminal ? "true" : "false"}`,
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export function startupStatus(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): StartupStatus {
  const entry = startupEntry(platform, env, home);
  const kind = startupPlatform(platform);
  return {
    supported: entry !== null,
    enabled: entry ? existsSync(entry.path) : false,
    platform: kind,
    path: entry ? entry.path : null,
    target: launchTarget(),
  };
}

/** Create the launch-at-login entry. Idempotent: re-running rewrites it. */
export function enableStartup(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
  target: LaunchTarget = launchTarget(),
): StartupResult {
  const entry = startupEntry(platform, env, home);
  if (!entry) return { ok: false, path: null, error: "Launch at login is not supported on this platform." };
  try {
    mkdirSync(dirname(entry.path), { recursive: true });
    if (entry.platform === "windows") {
      // PowerShell reports -EncodedCommand errors as CLIXML; print the plain message instead.
      const script = [
        "try {",
        windowsShortcutScript(entry.path, target),
        "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
      ].join("\n");
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      const result = Bun.spawnSync(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
        { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      if (result.exitCode !== 0) {
        const lines = result.stderr.toString().split(/\r?\n/);
        const detail = lines.find((line) => line.trim() && !/^(#< CLIXML|<Objs)/.test(line))?.trim();
        return { ok: false, path: entry.path, error: detail || "PowerShell could not write the shortcut" };
      }
    } else if (entry.platform === "macos") {
      writeFileSync(entry.path, launchAgentPlist(target), { mode: 0o644 });
    } else {
      // A packaged companion is a background process; it logs to companion.log. A source
      // checkout keeps the terminal so the dev sees its output.
      writeFileSync(entry.path, desktopEntry(target, !IS_COMPILED), { mode: 0o644 });
    }
    return { ok: true, path: entry.path };
  } catch (err) {
    return { ok: false, path: entry.path, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Remove the launch-at-login entry. Removing a missing entry is not an error. */
export function disableStartup(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): StartupResult {
  const entry = startupEntry(platform, env, home);
  if (!entry) return { ok: false, path: null, error: "Launch at login is not supported on this platform." };
  try {
    rmSync(entry.path, { force: true });
    return { ok: true, path: entry.path };
  } catch (err) {
    return { ok: false, path: entry.path, error: err instanceof Error ? err.message : String(err) };
  }
}
