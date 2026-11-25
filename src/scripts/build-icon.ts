/**
 * Draws the app icon: the portal's three slanted red bars on a dark rounded square.
 *
 *   bun run src/scripts/build-icon.ts      writes src/ui/app/icon.ico
 *
 * The .ico is committed, so this only runs when the artwork changes. Drawing it in code keeps
 * it sharp at every size (small sizes get thicker, pixel-friendly bars) and needs no tools.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

export const ICON_FILE = join(import.meta.dir, "..", "ui", "app", "icon.ico");
export const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

type Rgb = [number, number, number];
const BACKGROUND: Rgb = [0x14, 0x16, 0x1a];
const EDGE: Rgb = [0x2c, 0x31, 0x39];
const RED: Rgb = [0xe1, 0x06, 0x00];
/** The header fades its bars to 70% and 40%; brighter here so 16 px reads on a dark taskbar. */
const BARS = [1, 0.8, 0.6];
const SAMPLES = 8;

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Distance outside a rounded square centred in the unit box (negative inside). */
function roundedSquare(x: number, y: number, inset: number, radius: number): number {
  const half = 0.5 - inset - radius;
  const dx = Math.abs(x - 0.5) - half;
  const dy = Math.abs(y - 0.5) - half;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;
}

/** The colour at one point of the unit square, or null outside the icon. */
function sample(x: number, y: number, size: number): Rgb | null {
  const small = size <= 24;
  const radius = small ? 0.16 : 0.2;
  if (roundedSquare(x, y, 0, radius) > 0) return null;
  const border = small ? 0 : 0.02;
  if (border && roundedSquare(x, y, border, radius - border) > 0) return EDGE;

  const top = small ? 0.17 : 0.22;
  if (y < top || y > 1 - top) return BACKGROUND;
  const width = small ? 0.15 : 0.13;
  const gap = small ? 0.1 : 0.085;
  const slant = (0.5 - y) * 0.36;
  const start = 0.5 - (3 * width + 2 * gap) / 2;
  for (let i = 0; i < BARS.length; i += 1) {
    const left = start + i * (width + gap) + slant;
    if (x >= left && x <= left + width) return mix(BACKGROUND, RED, BARS[i]);
  }
  return BACKGROUND;
}

/** Straight-alpha RGBA pixels, top row first. */
export function renderIcon(size: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const colour = sample((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size, size);
          if (!colour) continue;
          r += colour[0];
          g += colour[1];
          b += colour[2];
          hits += 1;
        }
      }
      if (!hits) continue;
      const at = (py * size + px) * 4;
      pixels[at] = Math.round(r / hits);
      pixels[at + 1] = Math.round(g / hits);
      pixels[at + 2] = Math.round(b / hits);
      pixels[at + 3] = Math.round((hits / (SAMPLES * SAMPLES)) * 255);
    }
  }
  return pixels;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return chunk;
}

export function encodePng(pixels: Uint8Array, size: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) rows.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows, { level: 9 })),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

/** The classic 32-bit bitmap form, which every Windows icon reader understands. */
function encodeBitmap(pixels: Uint8Array, size: number): Buffer {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // colour rows plus the mask rows
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const colour = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = ((size - 1 - y) * size + x) * 4;
      colour.set([pixels[from + 2], pixels[from + 1], pixels[from], pixels[from + 3]], (y * size + x) * 4);
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, colour, mask]);
}

export function buildIcon(sizes = ICON_SIZES): Buffer {
  const images = sizes.map((size) =>
    size >= 256 ? encodePng(renderIcon(size), size) : encodeBitmap(renderIcon(size), size),
  );
  const directory = Buffer.alloc(6 + 16 * sizes.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    directory[at] = size >= 256 ? 0 : size;
    directory[at + 1] = size >= 256 ? 0 : size;
    directory.writeUInt16LE(1, at + 4);
    directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(images[i].length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += images[i].length;
  });
  return Buffer.concat([directory, ...images]);
}

if (import.meta.main) {
  const icon = buildIcon();
  writeFileSync(ICON_FILE, icon);
  console.log(`✓ ${ICON_FILE} (${ICON_SIZES.join(", ")} px, ${(icon.length / 1024).toFixed(1)} KB)`);
}
