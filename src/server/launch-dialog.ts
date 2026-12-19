/**
 * When Steam is running, setup cannot write the launch option itself (Steam rewrites its settings
 * file when it exits). This dialog offers both ways out: copy the line and paste it into the
 * game's Properties in Steam, or exit Steam and let setup write it. A plain message box cannot
 * hold selectable text or a Copy button, so this is a small WinForms window run by PowerShell,
 * which every Windows has. The texts reach it through environment variables, never the script.
 * The window takes the foreground and stays on top: setup has no other window to come back to.
 */
import { ACE_APP_ID } from "./discovery.ts";

export type LaunchDialogChoice = "retry" | "pasted" | "skip";

export interface LaunchDialogText {
  title: string;
  /** What to tell Steam, e.g. "Replace what's in Launch Options with:". */
  instruction: string;
  /** The exact value to paste. */
  value: string;
  /** What "Try again" does, e.g. "adds it for you". */
  retryDoes: string;
}

const SCRIPT = String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object System.Windows.Forms.Form
$f.Text = $env:DP_TITLE
$f.StartPosition = 'CenterScreen'
$f.FormBorderStyle = 'FixedDialog'
$f.MaximizeBox = $false
$f.MinimizeBox = $false
$f.TopMost = $true
$f.ClientSize = New-Object System.Drawing.Size(560, 200)
$script:y = 14
$f.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)
$bold = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
# Labels size to their text; each control goes below the previous one.
function L($text, $font, $gap) {
  $l = New-Object System.Windows.Forms.Label
  $l.Text = $text; $l.Left = 18; $l.Top = $script:y; $l.AutoSize = $true
  $l.MaximumSize = New-Object System.Drawing.Size(524, 0)
  if ($font) { $l.Font = $font }
  $f.Controls.Add($l)
  $script:y = $l.Top + $l.PreferredSize.Height + $gap
}
L 'Steam is running, so the launch option cannot be changed for you right now. Pick one:' $null 14
L '1. Paste it yourself (no restart)' $bold 4
L ('In Steam: Library > right-click Assetto Corsa EVO > Properties > General > Launch Options. ' + $env:DP_INSTRUCTION) $null 8
$t = New-Object System.Windows.Forms.TextBox
$t.Text = $env:DP_VALUE; $t.ReadOnly = $true; $t.Left = 18; $t.Top = $script:y; $t.Width = 524
$t.Font = New-Object System.Drawing.Font('Consolas', 10)
$t.Multiline = $true; $t.WordWrap = $true; $t.Height = 44
$t.BackColor = [System.Drawing.Color]::FromArgb(255, 248, 196)
$f.Controls.Add($t)
$script:y = $t.Bottom + 8
function B($text, $x, $y, $w) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text; $b.Left = $x; $b.Top = $y; $b.Width = $w; $b.Height = 30
  $f.Controls.Add($b); return $b
}
$copy = B 'Copy' 18 $script:y 110
$copy.Add_Click({ [System.Windows.Forms.Clipboard]::SetText($env:DP_VALUE); $copy.Text = 'Copied'; $t.SelectAll(); $t.Focus() })
$open = B 'Open in Steam' 136 $script:y 130
$open.Add_Click({ Start-Process ('steam://nav/games/details/' + $env:DP_APPID) })
$done = B 'Done, I pasted it' 392 $script:y 150
$script:y = $done.Bottom + 22
$done.Add_Click({ $f.Tag = 11; $f.Close() })
L '2. Exit Steam and let setup do it' $bold 4
L ('Exit Steam completely (Steam menu > Exit), then press Try again: setup ' + $env:DP_RETRY + '.') $null 8
$retry = B 'Try again' 392 $script:y 150
$retry.Add_Click({ $f.Tag = 10; $f.Close() })
$skip = B 'Skip' 18 $script:y 110
$f.ClientSize = New-Object System.Drawing.Size(560, ($retry.Bottom + 16))
$skip.Add_Click({ $f.Tag = 12; $f.Close() })
$f.Add_Shown({ $f.Activate(); $t.SelectAll(); $copy.Focus() })
# Started hidden (so no console flashes), Windows applies that to the first window shown.
# Show and hide this one once to use it up, so the dialog itself appears.
$f.Add_Load({ $f.Visible = $true })
$f.Show(); $f.Hide()
[void]$f.ShowDialog()
if ($f.Tag) { exit [int]$f.Tag } else { exit 12 }
`;

/** Shows the dialog and waits. Off Windows, or if PowerShell fails, the answer is "skip". */
export function launchOptionDialog(text: LaunchDialogText): LaunchDialogChoice {
  if (process.platform !== "win32") return "skip";
  try {
    const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
    const result = Bun.spawnSync(
      [
        "powershell.exe",
        "-NoProfile",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        encoded,
      ],
      {
        env: {
          ...process.env,
          DP_TITLE: text.title,
          DP_INSTRUCTION: text.instruction,
          DP_VALUE: text.value,
          DP_RETRY: text.retryDoes,
          DP_APPID: ACE_APP_ID,
        },
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      },
    );
    if (result.exitCode === 10) return "retry";
    if (result.exitCode === 11) return "pasted";
    return "skip";
  } catch {
    return "skip";
  }
}

const CHOOSE_SCRIPT = String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object System.Windows.Forms.Form
$f.Text = $env:DP_TITLE
$f.StartPosition = 'CenterScreen'
$f.FormBorderStyle = 'FixedDialog'
$f.MaximizeBox = $false
$f.MinimizeBox = $false
$f.TopMost = $true
$f.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)
$buttons = $env:DP_BUTTONS -split '\|'
$l = New-Object System.Windows.Forms.Label
$l.Text = $env:DP_MESSAGE; $l.Left = 18; $l.Top = 16; $l.AutoSize = $true
$l.MaximumSize = New-Object System.Drawing.Size(424, 0)
$f.Controls.Add($l)
for ($i = 0; $i -lt $buttons.Count; $i++) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $buttons[$i]; $b.Left = 18; $b.Top = $l.Top + $l.PreferredSize.Height + 16 + 40 * $i; $b.Width = 424; $b.Height = 32
  $b.Tag = $i + 20
  $b.Add_Click({ param($s) $f.Tag = $s.Tag; $f.Close() })
  $f.Controls.Add($b)
}
$f.ClientSize = New-Object System.Drawing.Size(460, ($l.Top + $l.PreferredSize.Height + 16 + 40 * $buttons.Count + 8))
$f.Add_Shown({ $f.Activate() })
# Started hidden (so no console flashes), Windows applies that to the first window shown.
# Show and hide this one once to use it up, so the dialog itself appears.
$f.Add_Load({ $f.Visible = $true })
$f.Show(); $f.Hide()
[void]$f.ShowDialog()
if ($f.Tag) { exit [int]$f.Tag } else { exit 12 }
`;

/** A window with a message and one button per choice; the index pressed, or -1 if closed. */
export function chooseDialog(title: string, message: string, buttons: string[]): number {
  if (process.platform !== "win32") return -1;
  try {
    const result = Bun.spawnSync(
      [
        "powershell.exe",
        "-NoProfile",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        Buffer.from(CHOOSE_SCRIPT, "utf16le").toString("base64"),
      ],
      {
        env: { ...process.env, DP_TITLE: title, DP_MESSAGE: message, DP_BUTTONS: buttons.join("|") },
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      },
    );
    const index = (result.exitCode ?? 0) - 20;
    return index >= 0 && index < buttons.length ? index : -1;
  } catch {
    return -1;
  }
}
