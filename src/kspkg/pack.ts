/** Writes a `.kspkg` (layout in `format.ts`). Blobs are stored plain; only the table is XOR'd. */
import { ENTRY_SIZE, FLAG_DIR, normalizePath, pathHash, TABLE_SIZE, xorKey } from "./format.ts";

const HEADER_SIZE = 0x100000;
const BLOB_ALIGN = 0x100000;
const PATH_FIELD = 0xe0;

export interface PackFile {
  path: string;
  data: Uint8Array;
}

export interface PackInput {
  files: PackFile[];
  /** Extra directory records (parents of the files are added automatically). */
  dirs?: string[];
}

/** Every path record the package will hold, files and directories, normalized and de-duplicated. */
export function packagePaths(input: PackInput): { files: string[]; dirs: string[] } {
  const files = input.files.map((f) => normalizePath(f.path));
  const dirs = new Set((input.dirs ?? []).map(normalizePath));
  for (const file of files) {
    const parts = file.split("\\");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("\\"));
  }
  return { files, dirs: [...dirs].sort() };
}

/** The hashes the package will add to the game's vector, in table order. */
export function packageHashes(input: PackInput): BigUint64Array {
  const { files, dirs } = packagePaths(input);
  const hashes = [...files, ...dirs].map(pathHash).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return BigUint64Array.from(hashes);
}

function entry(path: string, flags: number, size: number, offset: number): Uint8Array {
  if (!/^[\x20-\x7e]+$/.test(path)) throw new Error(`only plain ASCII paths are supported: ${path}`);
  if (path.length >= PATH_FIELD) throw new Error(`path too long for a table entry: ${path}`);
  const bytes = new Uint8Array(ENTRY_SIZE);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(path));
  view.setUint16(0xe4, flags, true);
  view.setInt16(0xe6, path.length, true);
  view.setBigUint64(0xe8, pathHash(path), true);
  view.setBigInt64(0xf0, BigInt(size), true);
  view.setBigInt64(0xf8, BigInt(offset), true);
  return bytes;
}

export function pack(input: PackInput): Uint8Array {
  const { dirs } = packagePaths(input);
  const blobBytes = input.files.reduce((n, f) => n + f.data.length, 0);
  const blobEnd = HEADER_SIZE + blobBytes;
  const tableAt = blobEnd + ((BLOB_ALIGN - (blobEnd % BLOB_ALIGN)) % BLOB_ALIGN);
  const out = new Uint8Array(tableAt + TABLE_SIZE);

  const records: { hash: bigint; bytes: Uint8Array }[] = [];
  let offset = HEADER_SIZE;
  for (const file of input.files) {
    const path = normalizePath(file.path);
    out.set(file.data, offset);
    records.push({ hash: pathHash(path), bytes: entry(path, 0, file.data.length, offset) });
    offset += file.data.length;
  }
  for (const dir of dirs) records.push({ hash: pathHash(dir), bytes: entry(dir, FLAG_DIR, 0, 0) });

  records.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  for (let i = 1; i < records.length; i++) {
    if (records[i].hash === records[i - 1].hash) throw new Error("two records share a hash");
  }
  if (records.length * ENTRY_SIZE > TABLE_SIZE) throw new Error("too many records for the table");

  // The whole table is XOR'd, including the empty remainder.
  const table = out.subarray(tableAt);
  records.forEach((r, i) => {
    table.set(r.bytes, i * ENTRY_SIZE);
  });
  xorKey(table);
  return out;
}
