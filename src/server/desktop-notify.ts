/**
 * Best-effort desktop notifications for race events.
 *
 * Windows uses a PowerShell toast (the shell's own AppUserModelID, so no install step);
 * macOS uses osascript; Linux uses notify-send. Failures are silent: the portal still has
 * its in-game/in-app notifications.
 */
import { notificationsEnabled } from "./notifications.ts";

function powershellString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function windowsToastScript(title: string, body: string): string {
  return [
    '$ErrorActionPreference = "Stop"',
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
    "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
    '$texts = $xml.GetElementsByTagName("text")',
    `$texts.Item(0).AppendChild($xml.CreateTextNode(${powershellString(title)})) | Out-Null`,
    `$texts.Item(1).AppendChild($xml.CreateTextNode(${powershellString(body)})) | Out-Null`,
    "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
    // The Windows PowerShell shortcut's AppUserModelID exists on stock Windows 10/11.
    "$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)",
  ].join("\n");
}

function appleScript(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

/** The command to run, or null on an unsupported platform. Exported for tests. */
export function notificationCommand(platform: NodeJS.Platform, title: string, body: string): string[] | null {
  if (platform === "win32") {
    const encoded = Buffer.from(windowsToastScript(title, body), "utf16le").toString("base64");
    // No -WindowStyle Hidden: the helper shares the companion's console, so that switch hides
    // the companion's own window. desktopNotify() spawns it with windowsHide instead.
    return ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
  }
  if (platform === "darwin") {
    return ["osascript", "-e", `display notification "${appleScript(body)}" with title "${appleScript(title)}"`];
  }
  if (platform === "linux") {
    return ["notify-send", "-a", "ACE Daily Portal", title, body];
  }
  return null;
}

/** Fire and forget. Returns false when notifications are off or no command exists. */
export function desktopNotify(title: string, body: string, force = false): boolean {
  if (!force && !notificationsEnabled()) return false;
  const command = notificationCommand(process.platform, title, body);
  if (!command) return false;
  try {
    Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
