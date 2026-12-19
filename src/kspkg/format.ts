/**
 * AC EVO's `.kspkg` package format (read side).
 *
 * Layout, as documented by ACE UI App Loader's `pack_kspkg.py` (MIT, Andreas Grech) and
 * checked against Kunos' SDK sample mod:
 *
 *   [0x100000-byte zero header][file blobs][pad to 1 MB][file table: 0x4000000 bytes]
 *
 * The table holds 0x100-byte entries sorted by hash; it ends at the first entry whose hash
 * is 0, and the whole table is XOR'd with an 8-byte key. Entry layout (little endian):
 *
 *   0x00 char[0xE0] path (lower case, backslashes, NUL padded)
 *   0xE0 int32      0
 *   0xE4 uint16     flags: 1 = directory, 0x100 = blob XOR'd with the same key
 *   0xE6 int16      path length
 *   0xE8 uint64     FNV-1a 64 of the path as UTF-16LE (what the game looks up)
 *   0xF0 int64      size
 *   0xF8 int64      offset of the blob from the start of the file
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export const KEY = 0x9f9721a97d1135c1n;
export const TABLE_SIZE = 0x4000000;
export const ENTRY_SIZE = 0x100;
export const FLAG_DIR = 0x1;
export const FLAG_XOR = 0x100;

const KEY_BYTES = new Uint8Array(new BigUint64Array([KEY]).buffer);

export interface Entry {
  path: string;
  flags: number;
  hash: bigint;
  size: number;
  offset: number;
}

/** Game paths are lower case with backslash separators. */
export function normalizePath(path: string): string {
  return path.replace(/\//g, "\\").replace(/^\\+/, "").toLowerCase();
}

/** FNV-1a 64 over the normalized path encoded as UTF-16LE. */
export function pathHash(path: string): bigint {
  const text = normalizePath(path);
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    for (const byte of [code & 0xff, code >> 8]) {
      hash ^= BigInt(byte);
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
  }
  return hash;
}

/** XOR in place with the package key, aligned to the start of `buf` (i.e. a blob or the table). */
export function xorKey(buf: Uint8Array): void {
  for (let i = 0; i < buf.length; i++) buf[i] ^= KEY_BYTES[i & 7];
}

export function parseTable(table: Uint8Array): Entry[] {
  const data = new Uint8Array(table);
  xorKey(data);
  const view = new DataView(data.buffer);
  const entries: Entry[] = [];
  for (let at = 0; at + ENTRY_SIZE <= data.length; at += ENTRY_SIZE) {
    const hash = view.getBigUint64(at + 0xe8, true);
    if (hash === 0n) break;
    const length = view.getInt16(at + 0xe6, true);
    entries.push({
      path: new TextDecoder("latin1").decode(data.subarray(at, at + Math.max(0, Math.min(length, 0xe0)))),
      flags: view.getUint16(at + 0xe4, true),
      hash,
      size: Number(view.getBigInt64(at + 0xf0, true)),
      offset: Number(view.getBigInt64(at + 0xf8, true)),
    });
  }
  return entries;
}

/** Reads a package's table (the last 64 MB) and, on demand, individual blobs. Never writes. */
export class PackageReader {
  readonly entries: Entry[];
  private readonly fd: number;

  constructor(readonly file: string) {
    this.fd = openSync(file, "r");
    const size = fstatSync(this.fd).size;
    if (size < TABLE_SIZE) throw new Error(`${file} is too small to be a .kspkg`);
    const table = new Uint8Array(TABLE_SIZE);
    readSync(this.fd, table, 0, TABLE_SIZE, size - TABLE_SIZE);
    this.entries = parseTable(table);
  }

  read(entry: Entry): Uint8Array {
    const data = new Uint8Array(entry.size);
    readSync(this.fd, data, 0, entry.size, entry.offset);
    if (entry.flags & FLAG_XOR) xorKey(data);
    return data;
  }

  close(): void {
    closeSync(this.fd);
  }
}
