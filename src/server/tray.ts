/**
 * Optional tray icon for the companion (Windows only).
 *
 * Bun has no tray API, so this keeps a small PowerShell helper alive and talks to it over
 * stdout: the helper prints `ready`, then one `action <name>` line per menu click. If
 * PowerShell or WinForms is unavailable the companion simply runs without a tray icon.
 *
 * The checkable "Update automatically" item is the desktop way to change settings.json;
 * the in-game settings panel and `bun run cli auto-update` are the other two.
 *
 * Off by default in a source checkout (`ACE_DAILY_PORTAL_TRAY=on` enables it for testing);
 * the packaged exe gets it automatically. `--no-tray` or `ACE_DAILY_PORTAL_TRAY=off` disables.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, IS_COMPILED } from "./paths.ts";

export type TrayAction = "open" | "settings" | "update" | "quit" | "auto-update on" | "auto-update off";

export interface TrayHandle {
  stop: () => void;
}

export function trayEnabled(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  compiled = IS_COMPILED,
): boolean {
  if (platform !== "win32") return false;
  if (env.ACE_DAILY_PORTAL_TRAY === "off") return false;
  return compiled || env.ACE_DAILY_PORTAL_TRAY === "on";
}

export function trayScript(parentId?: number, autoUpdate = true, iconFile?: string): string {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "function Send-Action([string]$name) {",
    "  [Console]::Out.WriteLine('action ' + $name)",
    "  [Console]::Out.Flush()",
    "}",
    "$notify = New-Object System.Windows.Forms.NotifyIcon",
    // ExtractAssociatedIcon reads the exe's own icon; the .ico works for a source checkout.
    iconFile
      ? `try { $notify.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon('${iconFile.replace(/'/g, "''")}') } catch { $notify.Icon = [System.Drawing.SystemIcons]::Application }`
      : "$notify.Icon = [System.Drawing.SystemIcons]::Application",
    "$notify.Text = 'ACE Daily Portal'",
    "$menu = New-Object System.Windows.Forms.ContextMenuStrip",
    "$open = $menu.Items.Add('Open portal')",
    "$open.add_Click({ Send-Action 'open' })",
    "$settings = $menu.Items.Add('Settings')",
    "$settings.add_Click({ Send-Action 'settings' })",
    "$null = $menu.Items.Add('-')",
    "$check = $menu.Items.Add('Check for updates')",
    "$check.add_Click({ Send-Action 'update' })",
    "$auto = $menu.Items.Add('Update automatically')",
    "$auto.CheckOnClick = $true",
    `$auto.Checked = $${autoUpdate ? "true" : "false"}`,
    "$auto.add_Click({ if ($auto.Checked) { Send-Action 'auto-update on' } else { Send-Action 'auto-update off' } })",
    "$null = $menu.Items.Add('-')",
    "$quit = $menu.Items.Add('Quit')",
    "$quit.add_Click({ Send-Action 'quit'; [System.Windows.Forms.Application]::ExitThread() })",
    "$notify.ContextMenuStrip = $menu",
    "$notify.add_DoubleClick({ Send-Action 'open' })",
  ];
  if (parentId) {
    // A force-killed companion cannot clean up after itself: leave with it.
    lines.push(
      "$watch = New-Object System.Windows.Forms.Timer",
      "$watch.Interval = 5000",
      `$watch.add_Tick({ try { $null = [System.Diagnostics.Process]::GetProcessById(${parentId}) } catch { [System.Windows.Forms.Application]::ExitThread() } })`,
      "$watch.Start()",
    );
  }
  lines.push(
    "$notify.Visible = $true",
    "[Console]::Out.WriteLine('ready')",
    "[Console]::Out.Flush()",
    "$context = New-Object System.Windows.Forms.ApplicationContext",
    "[System.Windows.Forms.Application]::Run($context)",
    "$notify.Visible = $false",
    "$notify.Dispose()",
    "",
  );
  return lines.join("\n");
}

export interface StartTrayOptions {
  onAction: (action: TrayAction) => void;
  /** Initial state of the "Update automatically" checkbox. */
  autoUpdate?: boolean;
  /** The exe or .ico whose icon to show. */
  iconFile?: string;
  /** Called for "icon ready" and for failures; failures are not fatal. */
  log?: (message: string) => void;
}

/** Start the helper. Returns null when the tray is off or could not start. */
export function startTray(options: StartTrayOptions): TrayHandle | null {
  if (!trayEnabled()) return null;
  const log = options.log || (() => {});

  let scriptPath: string;
  let spawned: ReturnType<typeof Bun.spawn>;
  try {
    scriptPath = join(dataDir(), "tray.ps1");
    // The BOM makes Windows PowerShell read it as UTF-8: the icon path may hold accents.
    writeFileSync(scriptPath, `\ufeff${trayScript(process.pid, options.autoUpdate, options.iconFile)}`);
    spawned = Bun.spawn(
      ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      // windowsHide gives the helper its own hidden console. "-WindowStyle Hidden" would hide
      // the companion's window instead, because the helper inherits that console.
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
  } catch (err) {
    log(`tray icon unavailable: ${err instanceof Error ? err.message : err}`);
    return null;
  }

  const proc = spawned;
  let stopped = false;
  let ready = false;
  let stderr = "";
  const stderrStream = proc.stderr as ReadableStream<Uint8Array> | undefined;
  const stdoutStream = proc.stdout as ReadableStream<Uint8Array> | undefined;

  if (stderrStream) {
    void new Response(stderrStream).text().then((output) => {
      stderr = output.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400);
    });
  }

  if (!stdoutStream) {
    log("tray icon unavailable: PowerShell produced no output stream");
    try {
      proc.kill();
    } catch {
      // already gone
    }
    return null;
  }

  void (async () => {
    const reader = stdoutStream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line === "ready") {
            ready = true;
            log("tray icon ready");
          } else if (line.startsWith("action ")) {
            options.onAction(line.slice(7).trim() as TrayAction);
          }
          newline = buffer.indexOf("\n");
        }
      }
    } catch {
      // the helper went away; handled below
    }
    if (!ready && !stopped) {
      log(`tray icon unavailable${stderr ? `: ${stderr}` : ""}`);
    }
  })();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      proc.kill();
    } catch {
      // already gone
    }
  };
  // shutdown() calls process.exit(); the icon must not outlive the companion.
  process.on("exit", stop);

  return { stop };
}
