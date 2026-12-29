/**
 * The companion's icon in the Windows notification area, its menu and its notifications. Win32
 * calls from this process, so there is no helper program beside the game.
 *
 * The icon needs a window to report clicks to: a hidden one, whose messages are read on a timer.
 * While the menu is open Windows runs its own loop and the companion waits; it closes as soon as
 * the player clicks anywhere else.
 */
import { dlopen, FFIType, JSCallback, ptr } from "bun:ffi";
import { join } from "node:path";
import { IS_COMPILED } from "./paths.ts";

const { ptr: P, i32, u32, i64, u64 } = FFIType;

const CLASS_NAME = "AceDailyPortalTray";
const PUMP_MS = 100;
/** A menu left open holds up everything else in this process, so it closes by itself. */
const MENU_MAX_MS = 30_000;
const WM_CLOSE = 0x0010;
const WM_TIMER = 0x0113;
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONUP = 0x0205;
/** WM_APP + 1: what the icon sends our window when the mouse does something on it. */
const WM_TRAY = 0x8001;
const NIM_ADD = 0;
const NIM_MODIFY = 1;
const NIM_DELETE = 2;
/** NIF_MESSAGE | NIF_ICON | NIF_TIP */
const NOTIFY_FLAGS = 0x1 | 0x2 | 0x4;
/** NIF_INFO: show a notification. */
const NIF_INFO = 0x10;
const MF_GRAYED = 0x1;
const MF_CHECKED = 0x8;
const MF_SEPARATOR = 0x800;
/** TPM_RIGHTBUTTON | TPM_NONOTIFY | TPM_RETURNCMD */
const MENU_FLAGS = 0x2 | 0x80 | 0x100;

export type TrayItem = "separator" | { label: string; disabled?: boolean; checked?: boolean; onClick?: () => void };

export interface TrayOptions {
  tooltip: string;
  /** Asked each time the menu opens, so it is always current. */
  menu: () => TrayItem[];
  /** Windows or another program asked the app to close (taskkill, for one). */
  onClose: () => void;
}

export interface Tray {
  /** A Windows notification from the icon. */
  notify: (title: string, body: string) => void;
  stop: () => void;
}

const wide = (value: string) => Buffer.from(`${value}\0`, "utf16le");

function libraries() {
  const user32 = dlopen("user32.dll", {
    AppendMenuW: { args: [u64, u32, u64, P], returns: i32 },
    CreatePopupMenu: { args: [], returns: u64 },
    CreateWindowExW: { args: [u32, P, P, u32, i32, i32, i32, i32, u64, u64, u64, u64], returns: u64 },
    DefWindowProcW: { args: [u64, u32, u64, i64], returns: i64 },
    DestroyIcon: { args: [u64], returns: i32 },
    DestroyMenu: { args: [u64], returns: i32 },
    DestroyWindow: { args: [u64], returns: i32 },
    DispatchMessageW: { args: [P], returns: i64 },
    EndMenu: { args: [], returns: i32 },
    GetCursorPos: { args: [P], returns: i32 },
    KillTimer: { args: [u64, u64], returns: i32 },
    LoadImageW: { args: [u64, P, u32, i32, i32, u32], returns: u64 },
    PeekMessageW: { args: [P, u64, u32, u32, u32], returns: i32 },
    PostMessageW: { args: [u64, u32, u64, i64], returns: i32 },
    RegisterClassExW: { args: [P], returns: u32 },
    RegisterWindowMessageW: { args: [P], returns: u32 },
    SetForegroundWindow: { args: [u64], returns: i32 },
    SetTimer: { args: [u64, u64, u32, u64], returns: u64 },
    TrackPopupMenu: { args: [u64, u32, i32, i32, i32, u64, P], returns: i32 },
    UnregisterClassW: { args: [P, u64], returns: i32 },
  }).symbols;
  const shell32 = dlopen("shell32.dll", {
    ExtractIconExW: { args: [P, i32, P, P, u32], returns: u32 },
    Shell_NotifyIconW: { args: [u32, P], returns: i32 },
  }).symbols;
  const kernel32 = dlopen("kernel32.dll", {
    GetModuleHandleW: { args: [P], returns: u64 },
  }).symbols;
  return { user32, shell32, kernel32 };
}

/** The exe's own icon, or assets/icon.ico from a source checkout. */
function loadIcon({ user32, shell32 }: ReturnType<typeof libraries>): bigint {
  if (IS_COMPILED) {
    const small = new BigUint64Array(1);
    shell32.ExtractIconExW(ptr(wide(process.execPath)), 0, null, ptr(small), 1);
    return small[0];
  }
  const file = join(import.meta.dir, "..", "..", "assets", "icon.ico");
  // IMAGE_ICON, 16x16, LR_LOADFROMFILE
  return BigInt(user32.LoadImageW(0n, ptr(wide(file)), 1, 16, 16, 0x10));
}

/** Show the icon. Null off Windows or when it cannot be created: the companion runs without it. */
export function startTray(options: TrayOptions): Tray | null {
  if (process.platform !== "win32") return null;
  try {
    return createTray(options);
  } catch (err) {
    console.error(`[tray] no icon: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/** Open a folder or a web page the way Explorer would. */
export function shellOpen(target: string): boolean {
  if (process.platform !== "win32") return false;
  const { ShellExecuteW } = dlopen("shell32.dll", {
    ShellExecuteW: { args: [u64, P, P, P, P, i32], returns: u64 },
  }).symbols;
  // SW_SHOWNORMAL; anything above 32 is success.
  return Number(ShellExecuteW(0n, ptr(wide("open")), ptr(wide(target)), null, null, 1)) > 32;
}

function createTray({ tooltip, menu: items, onClose }: TrayOptions): Tray {
  const libs = libraries();
  const { user32, shell32, kernel32 } = libs;
  const instance = BigInt(kernel32.GetModuleHandleW(null));
  const className = wide(CLASS_NAME);
  const titleText = wide(tooltip);
  // Explorer sends this to every window when the taskbar is created again (after a crash).
  const taskbarCreated = user32.RegisterWindowMessageW(ptr(wide("TaskbarCreated")));

  let menuWanted = false;
  let iconWanted = false;
  let closeWanted = false;
  const windowProc = new JSCallback(
    (hwnd: bigint, message: number, wParam: bigint, lParam: bigint) => {
      if (message === WM_TRAY) {
        const mouse = Number(lParam);
        if (mouse === WM_RBUTTONUP || mouse === WM_LBUTTONUP) menuWanted = true;
        return 0n;
      }
      if (message === WM_CLOSE) {
        // The default would destroy the window and leave the companion running without its icon.
        closeWanted = true;
        user32.EndMenu();
        return 0n;
      }
      if (message === WM_TIMER) {
        user32.EndMenu();
        return 0n;
      }
      if (message === taskbarCreated) iconWanted = true;
      return user32.DefWindowProcW(hwnd, message, wParam, lParam);
    },
    { args: [u64, u32, u64, i64], returns: i64 },
  );

  // WNDCLASSEXW
  const windowClass = Buffer.alloc(80);
  windowClass.writeUInt32LE(80, 0);
  windowClass.writeBigUInt64LE(BigInt(windowProc.ptr ?? 0), 8);
  windowClass.writeBigUInt64LE(instance, 24);
  windowClass.writeBigUInt64LE(BigInt(ptr(className)), 64);
  if (!user32.RegisterClassExW(ptr(windowClass))) {
    windowProc.close();
    throw new Error("the window class was refused");
  }
  // Never shown. Not a message-only window: those do not hear about a new taskbar.
  const window = BigInt(user32.CreateWindowExW(0, ptr(className), ptr(titleText), 0, 0, 0, 0, 0, 0n, 0n, instance, 0n));
  if (!window) {
    user32.UnregisterClassW(ptr(className), instance);
    windowProc.close();
    throw new Error("the hidden window was refused");
  }

  // NOTIFYICONDATAW
  const icon = loadIcon(libs);
  const data = Buffer.alloc(976);
  data.writeUInt32LE(976, 0);
  data.writeBigUInt64LE(window, 8);
  data.writeUInt32LE(1, 16);
  data.writeUInt32LE(NOTIFY_FLAGS, 20);
  data.writeUInt32LE(WM_TRAY, 24);
  data.writeBigUInt64LE(icon, 32);
  data.write(tooltip.slice(0, 127), 40, "utf16le");
  const addIcon = () => {
    if (!shell32.Shell_NotifyIconW(NIM_ADD, ptr(data))) console.error("[tray] Windows did not take the icon");
  };

  const showMenu = () => {
    const entries = items();
    const menu = BigInt(user32.CreatePopupMenu());
    if (!menu) return;
    // An item's id is its place in the list, from 1: 0 means nothing was picked.
    entries.forEach((item, index) => {
      if (item === "separator") return user32.AppendMenuW(menu, MF_SEPARATOR, 0n, null);
      const flags = (item.disabled ? MF_GRAYED : 0) | (item.checked ? MF_CHECKED : 0);
      return user32.AppendMenuW(menu, flags, BigInt(index + 1), ptr(wide(item.label)));
    });
    const cursor = new Int32Array(2);
    user32.GetCursorPos(ptr(cursor));
    // Both calls around it are needed for the menu to close when the player clicks elsewhere.
    user32.SetForegroundWindow(window);
    user32.SetTimer(window, 1n, MENU_MAX_MS, 0n);
    const picked = user32.TrackPopupMenu(menu, MENU_FLAGS, cursor[0], cursor[1], 0, window, null);
    user32.KillTimer(window, 1n);
    user32.PostMessageW(window, 0, 0n, 0n);
    user32.DestroyMenu(menu);
    const item = entries[picked - 1];
    if (item && item !== "separator") item.onClick?.();
  };

  /** Steam's wrapper runs in this process too: a menu problem must not end it. */
  const guarded = (action: () => void) => {
    try {
      action();
    } catch (err) {
      console.error(`[tray] ${err instanceof Error ? err.message : err}`);
    }
  };

  const message = Buffer.alloc(48);
  const pump = setInterval(() => {
    // PM_REMOVE
    while (user32.PeekMessageW(ptr(message), 0n, 0, 0, 1)) user32.DispatchMessageW(ptr(message));
    if (iconWanted) {
      iconWanted = false;
      addIcon();
    }
    if (menuWanted) {
      menuWanted = false;
      guarded(showMenu);
    }
    if (closeWanted) {
      closeWanted = false;
      guarded(onClose);
    }
  }, PUMP_MS);

  const notify = (heading: string, body: string) => {
    if (stopped) return;
    const info = Buffer.from(data);
    info.writeUInt32LE(NIF_INFO, 20);
    info.write(body.slice(0, 255), 304, "utf16le");
    info.write(heading.slice(0, 63), 820, "utf16le");
    // NIIF_INFO
    info.writeUInt32LE(1, 948);
    shell32.Shell_NotifyIconW(NIM_MODIFY, ptr(info));
  };

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", stop);
    clearInterval(pump);
    shell32.Shell_NotifyIconW(NIM_DELETE, ptr(data));
    user32.DestroyWindow(window);
    user32.UnregisterClassW(ptr(className), instance);
    if (icon) user32.DestroyIcon(icon);
    windowProc.close();
  };
  // Without this the icon stays behind until the mouse passes over it.
  process.on("exit", stop);
  addIcon();
  return { notify, stop };
}
