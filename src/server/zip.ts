/**
 * A minimal zip reader for the App Loader release.
 *
 * It used to shell out to `tar`, which only reads zips when it is bsdtar: GNU tar (most Linux
 * distributions, or Git Bash's on Windows) cannot, and takes "C:\..." for a remote host.
 * Stored and deflated entries cover every release zip; anything else is an error.
 */
import { crc32, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  size: number;
  /** Unpack this entry; throws when the data is corrupt. */
  read: () => Uint8Array;
}

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

export function readZip(bytes: Uint8Array): ZipEntry[] {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = (why: string) => new Error(`could not read the zip: ${why}`);

  // The end record is 22 bytes plus a comment of at most 64 KB.
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at -= 1) {
    if (zip.readUInt32LE(at) === END) {
      end = at;
      break;
    }
  }
  if (end < 0) throw invalid("no end record");

  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== CENTRAL) throw invalid("broken directory");
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf-8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;

    entries.push({
      name,
      size,
      read: () => {
        if (flags & 1) throw invalid(`${name} is encrypted`);
        if (size > MAX_ENTRY_BYTES) throw invalid(`${name} is too large`);
        if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL) throw invalid(`${name} has no data`);
        // The local header's own name/extra lengths may differ from the directory's.
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        if (start + packed > zip.length) throw invalid(`${name} is truncated`);
        const data = zip.subarray(start, start + packed);
        let out: Uint8Array;
        if (method === 0) out = data;
        else if (method === 8) out = inflateRawSync(data, { maxOutputLength: Math.max(size, 1) });
        else throw invalid(`${name} uses compression method ${method}`);
        if (out.length !== size || crc32(out) >>> 0 !== crc) throw invalid(`${name} is corrupt`);
        return out;
      },
    });
  }
  return entries;
}
