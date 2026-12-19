/**
 * The few Win32 calls the packaged exe needs. It is built without a console (a tray app), so it
 * cannot print an error or ask a question the usual way, and Steam's wrapper mode must hand the
 * game its command line untouched. Everything degrades to "did nothing" elsewhere.
 */
import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";
import { openSync, writeSync } from "node:fs";

const ATTACH_PARENT_PROCESS = 0xffffffff;
const STD_OUTPUT_HANDLE = 0xfffffff5;
const FILE_TYPE_DISK = 1;
const FILE_TYPE_PIPE = 3;

function kernel32() {
  return dlopen("kernel32.dll", {
    AttachConsole: { args: [FFIType.u32], returns: FFIType.i32 },
    GetCommandLineW: { args: [], returns: FFIType.ptr },
    GetFileType: { args: [FFIType.u64], returns: FFIType.u32 },
    GetStdHandle: { args: [FFIType.u32], returns: FFIType.u64 },
    lstrlenW: { args: [FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
}

/** This process's command line exactly as it was passed, or null. */
export function rawCommandLine(): string | null {
  if (process.platform !== "win32") return null;
  try {
    const { GetCommandLineW, lstrlenW } = kernel32();
    const text = GetCommandLineW();
    if (!text) return null;
    return Buffer.from(toArrayBuffer(text, 0, lstrlenW(text) * 2)).toString("utf16le");
  } catch {
    return null;
  }
}

/**
 * Make console.log reach the terminal a player typed a command in (`--version`, `--steam-launch`).
 * Redirected or piped output already works and is left alone.
 */
export function attachParentConsole(): void {
  if (process.platform !== "win32") return;
  try {
    const { AttachConsole, GetFileType, GetStdHandle } = kernel32();
    const type = GetFileType(GetStdHandle(STD_OUTPUT_HANDLE));
    if (type === FILE_TYPE_DISK || type === FILE_TYPE_PIPE) return;
    if (!AttachConsole(ATTACH_PARENT_PROCESS)) return; // started from Explorer: no one to print to
    const out = openSync("\\\\.\\CONOUT$", "w");
    const write = (...args: unknown[]) => void writeSync(out, `${args.map(String).join(" ")}\r\n`);
    console.log = write;
    console.error = write;
    write("");
  } catch {
    // no console: the output is simply not shown
  }
}

/** A message box for a problem the player has to know about. Blocks until it is closed. */
export function messageBox(text: string, title = "ACE Daily Portal"): boolean {
  if (process.platform !== "win32") return false;
  try {
    const { MessageBoxW } = dlopen("user32.dll", {
      MessageBoxW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    }).symbols;
    const wide = (value: string) => Buffer.from(`${value}\0`, "utf16le");
    // MB_ICONWARNING | MB_SETFOREGROUND
    return MessageBoxW(null, ptr(wide(text)), ptr(wide(title)), 0x30 | 0x10000) > 0;
  } catch {
    return false;
  }
}

/** A Yes/No question; true for Yes. Off Windows (or on failure) the answer is `fallback`. */
export function askYesNo(text: string, title = "ACE Daily Portal", fallback = false): boolean {
  if (process.platform !== "win32") return fallback;
  try {
    const { MessageBoxW } = dlopen("user32.dll", {
      MessageBoxW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    }).symbols;
    const wide = (value: string) => Buffer.from(`${value}\0`, "utf16le");
    // MB_YESNO | MB_ICONQUESTION | MB_SETFOREGROUND; IDYES = 6
    return MessageBoxW(null, ptr(wide(text)), ptr(wide(title)), 0x4 | 0x20 | 0x10000) === 6;
  } catch {
    return fallback;
  }
}

/** An information box (no warning icon). */
export function infoBox(text: string, title = "ACE Daily Portal"): void {
  if (process.platform !== "win32") {
    console.log(text);
    return;
  }
  try {
    const { MessageBoxW } = dlopen("user32.dll", {
      MessageBoxW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    }).symbols;
    const wide = (value: string) => Buffer.from(`${value}\0`, "utf16le");
    // MB_ICONINFORMATION | MB_SETFOREGROUND
    MessageBoxW(null, ptr(wide(text)), ptr(wide(title)), 0x40 | 0x10000);
  } catch {
    console.log(text);
  }
}
