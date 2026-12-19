import { describe, expect, test } from "bun:test";
import { ENTRY_SIZE, FLAG_DIR, FLAG_XOR, normalizePath, parseTable, pathHash, xorKey } from "../src/kspkg/format.ts";

describe("pathHash", () => {
  test("matches the hashes in the game's own content.kspkg (0.10.2)", () => {
    expect(pathHash("uiresources\\menu.html")).toBe(0x0b0700bc1a6a3684n);
    expect(pathHash("uiresources\\js\\cohtml.js")).toBe(0xc6c47f3dd67382afn);
  });

  test("normalizes case and slashes first", () => {
    expect(normalizePath("/UIResources/JS/cohtml.js")).toBe("uiresources\\js\\cohtml.js");
    expect(pathHash("UIResources/JS/cohtml.js")).toBe(pathHash("uiresources\\js\\cohtml.js"));
  });
});

function entry(path: string, flags: number, size: number, offset: number): Uint8Array {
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

test("parseTable reads XOR'd entries and stops at the first empty one", () => {
  const table = new Uint8Array(ENTRY_SIZE * 4);
  table.set(entry("uiresources", FLAG_DIR, 0, 0), 0);
  table.set(entry("uiresources\\menu.html", FLAG_XOR, 1224, 0x100000), ENTRY_SIZE);
  // the third slot stays zero: the end of the table, even though another entry follows
  table.set(entry("uiresources\\hidden.html", 0, 1, 2), ENTRY_SIZE * 3);
  xorKey(table);

  const entries = parseTable(table);
  expect(entries.map((e) => e.path)).toEqual(["uiresources", "uiresources\\menu.html"]);
  expect(entries[1]).toMatchObject({ flags: FLAG_XOR, size: 1224, offset: 0x100000 });
});

test("xorKey is its own inverse", () => {
  const data = new TextEncoder().encode("<!DOCTYPE html>");
  const copy = new Uint8Array(data);
  xorKey(copy);
  expect(copy).not.toEqual(data);
  xorKey(copy);
  expect(copy).toEqual(data);
});
