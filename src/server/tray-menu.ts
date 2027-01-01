/** What the tray menu says and does; tray.ts draws it. */
import type { AcevoHealth } from "./api.ts";
import type { TrayItem } from "./tray.ts";
import type { UpdateInfo } from "./version.ts";

/**
 * The one-click update, from the click on. The menu shows it because nothing else is certain to:
 * players can have Windows notifications switched off.
 */
export type UpdateProgress =
  | { state: "downloading"; version: string; percent: number }
  | { state: "installed"; version: string }
  | { state: "failed"; version: string; reason: string };

export interface MenuState {
  version: string;
  health: AcevoHealth;
  auth: { authenticated: boolean; expired?: boolean };
  update: UpdateInfo | null;
  progress: UpdateProgress | null;
  startWithGame: boolean;
}

export interface MenuActions {
  openPortal: () => void;
  openLogs: () => void;
  signOut: () => void;
  checkForUpdates: () => void;
  download: (update: UpdateInfo) => void;
  setStartWithGame: (on: boolean) => void;
  close: () => void;
}

/** One line on whether the companion is doing its job. */
export function statusLine({ health, auth }: Pick<MenuState, "health" | "auth">): string {
  if (health === "unknown") return "Connecting to acevo.gg…";
  if (health === "unreachable") return "Can't reach acevo.gg";
  if (health === "changed") return "acevo.gg changed: the portal needs an update";
  if (auth.authenticated) return "Connected to acevo.gg, signed in";
  return `Connected to acevo.gg, ${auth.expired ? "sign-in expired" : "signed out"}`;
}

function updateItems({ update, progress }: MenuState, actions: MenuActions): TrayItem[] {
  if (progress?.state === "downloading") {
    return [{ label: `Downloading version ${progress.version}… ${progress.percent}%`, disabled: true }];
  }
  const check: TrayItem = { label: "Check for updates", onClick: actions.checkForUpdates };
  const installed = progress?.state === "installed" ? progress.version : null;
  const items: TrayItem[] = [];
  if (installed) items.push({ label: `Version ${installed} installed: restart to use it`, disabled: true });
  if (!update || update.latest === installed) return [...items, check];
  if (progress?.state === "failed") items.push({ label: `Update failed: ${progress.reason}`, disabled: true });
  return [...items, { label: `Install version ${update.latest}`, onClick: () => actions.download(update) }];
}

export function trayMenu(state: MenuState, actions: MenuActions): TrayItem[] {
  return [
    { label: `ACE Daily Portal ${state.version}`, disabled: true },
    { label: statusLine(state), disabled: true },
    "separator",
    { label: "Open portal", onClick: actions.openPortal },
    { label: "Open logs folder", onClick: actions.openLogs },
    ...(state.auth.authenticated ? [{ label: "Sign out of acevo.gg", onClick: actions.signOut }] : []),
    ...updateItems(state, actions),
    {
      label: "Start with game",
      checked: state.startWithGame,
      onClick: () => actions.setStartWithGame(!state.startWithGame),
    },
    "separator",
    { label: "Close companion app", onClick: actions.close },
  ];
}
