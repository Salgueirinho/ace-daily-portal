/**
 * Encrypts what must not be readable in a copied file (the acevo.gg cookies) with Windows'
 * data protection: only this Windows account on this PC can decrypt it. There is no such
 * service to lean on elsewhere, where the file's 0600 mode is the protection.
 */
import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

const { ptr: P, i32, u32, u64 } = FFIType;
/** CRYPTPROTECT_UI_FORBIDDEN: fail rather than ask the player anything. */
const NO_UI = 0x1;

function crypt(call: "CryptProtectData" | "CryptUnprotectData", input: Uint8Array): Uint8Array | null {
  if (process.platform !== "win32" || !input.length) return null;
  try {
    const signature = { args: [P, P, P, P, P, u32, P], returns: i32 } as const;
    const crypt32 = dlopen("crypt32.dll", { CryptProtectData: signature, CryptUnprotectData: signature }).symbols;
    const { LocalFree } = dlopen("kernel32.dll", { LocalFree: { args: [u64], returns: u64 } }).symbols;
    // DATA_BLOB: a length, padding, a pointer.
    const source = new BigUint64Array([BigInt(input.length), BigInt(ptr(input))]);
    const result = new BigUint64Array(2);
    if (!crypt32[call](ptr(source), null, null, null, null, NO_UI, ptr(result))) return null;
    const length = Number(result[0] & 0xffffffffn);
    const address = Number(result[1]) as Parameters<typeof toArrayBuffer>[0];
    // Copied out before Windows' own buffer is wiped and freed.
    const view = new Uint8Array(toArrayBuffer(address, 0, length));
    const copy = new Uint8Array(view);
    view.fill(0);
    LocalFree(result[1]);
    return copy;
  } catch {
    return null;
  }
}

/** The encrypted text in base64, or null where that is not possible. */
export function protectText(text: string): string | null {
  const bytes = crypt("CryptProtectData", new TextEncoder().encode(text));
  return bytes && Buffer.from(bytes).toString("base64");
}

/** Null when it was encrypted by another account or PC, or is damaged. */
export function unprotectText(value: string): string | null {
  const bytes = crypt("CryptUnprotectData", Buffer.from(value, "base64"));
  return bytes && new TextDecoder().decode(bytes);
}
