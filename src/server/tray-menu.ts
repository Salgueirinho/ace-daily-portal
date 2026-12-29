/** What the tray menu says and does; tray.ts draws it. */
import type { AcevoHealth } from "./api.ts";
import type { TrayItem } from "./tray.ts";
import type { UpdateInfo } from "./version.ts";

export interface MenuState {
  version: string;
  health: AcevoHealth;
  auth: { authenticated: boolean; expired?: boolean };
  update: UpdateInfo | null;
  startWithGame: boolean;
}

export interface MenuActions {
  openPortal: () => void;
  openLogs: () => void;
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

export function trayMenu(state: MenuState, actions: MenuActions): TrayItem[] {
  const { update } = state;
  return [
    { label: `ACE Daily Portal ${state.version}`, disabled: true },
    { label: statusLine(state), disabled: true },
    "separator",
    { label: "Open portal", onClick: actions.openPortal },
    { label: "Open logs folder", onClick: actions.openLogs },
    update
      ? { label: `Install version ${update.latest}`, onClick: () => actions.download(update) }
      : { label: "Check for updates", onClick: actions.checkForUpdates },
    {
      label: "Start with game",
      checked: state.startWithGame,
      onClick: () => actions.setStartWithGame(!state.startWithGame),
    },
    "separator",
    { label: "Close companion app", onClick: actions.close },
  ];
}
