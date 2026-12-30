/** Reading text values from the Windows registry. */
import { dlopen, FFIType, ptr } from "bun:ffi";

const HIVES = { HKCU: 0x80000001n, HKLM: 0x80000002n };
/** REG_SZ, or REG_EXPAND_SZ with its variables filled in. */
const RRF_RT_REG_SZ = 0x2;
const MAX_CHARS = 4096;

const wide = (text: string) => new Uint8Array(Buffer.from(`${text}\0`, "utf16le"));

/**
 * One text value, or null when it is missing, empty or unreadable. Not through reg.exe, which
 * prints accented letters in the console's code page and so breaks paths that have them.
 */
export function registryText(hive: keyof typeof HIVES, key: string, name: string): string | null {
  if (process.platform !== "win32") return null;
  try {
    const { symbols, close } = dlopen("advapi32.dll", {
      RegGetValueW: {
        args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
    });
    try {
      const data = new Uint8Array(MAX_CHARS * 2);
      const size = new Uint32Array([data.byteLength]);
      const status = symbols.RegGetValueW(
        HIVES[hive],
        ptr(wide(key)),
        ptr(wide(name)),
        RRF_RT_REG_SZ,
        null,
        ptr(data),
        ptr(size),
      );
      if (status !== 0) return null;
      const text = Buffer.from(data.buffer, 0, size[0]).toString("utf16le");
      return text.replace(/\0+$/, "").trim() || null;
    } finally {
      close();
    }
  } catch {
    return null;
  }
}
