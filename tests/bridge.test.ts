import { describe, expect, test } from "bun:test";
import { OUTBOX_KEY, parseOutbox, readStorageValue } from "../src/server/bridge.ts";

// ui_storage.uistorage is a protobuf: repeated field 1 = { 1: key, 2: value }.
function varint(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 0x80;
    out.push(byte);
  } while (v > 0);
  return out;
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function lengthField(field: number, payload: Uint8Array): number[] {
  return [...varint(field * 8 + 2), ...varint(payload.length), ...payload];
}

function storage(entries: Array<{ key: string; value: string }>, extra?: number[]): Uint8Array {
  const bytes: number[] = extra ? [...extra] : [];
  for (const { key, value } of entries) {
    const entry = [...lengthField(1, text(key)), ...lengthField(2, text(value))];
    bytes.push(...lengthField(1, new Uint8Array(entry)));
  }
  return new Uint8Array(bytes);
}

describe("readStorageValue", () => {
  test("finds a key among unrelated fields", () => {
    // Field 2, wire type 0: a varint the reader must skip.
    const extra = [...varint(2 * 8 + 0), ...varint(7)];
    const bytes = storage(
      [
        { key: "other.settings", value: '{"a":1}' },
        { key: OUTBOX_KEY, value: '{"requests":[]}' },
      ],
      extra,
    );

    expect(readStorageValue(bytes, OUTBOX_KEY)).toBe('{"requests":[]}');
    expect(readStorageValue(bytes, "other.settings")).toBe('{"a":1}');
  });

  test("returns null for a missing key", () => {
    expect(readStorageValue(storage([{ key: "a", value: "b" }]), "missing")).toBeNull();
  });
});

describe("parseOutbox", () => {
  const request = { id: "r1", method: "POST", path: "/api/daily-races/x/register", body: { carId: "11" } };

  test("reads a single-encoded value", () => {
    const value = JSON.stringify({ requests: [request] });
    expect(parseOutbox(value)).toEqual([request]);
  });

  test("reads the engine's double-encoded value", () => {
    // persist.writeStore serialises the string once more.
    const value = JSON.stringify(JSON.stringify({ requests: [request] }));
    expect(parseOutbox(value)).toEqual([request]);
  });

  test("drops entries that are not requests", () => {
    const value = JSON.stringify({ requests: [request, null, { method: "GET" }, { id: 42 }] });
    expect(parseOutbox(value)).toEqual([request]);
  });

  test("returns nothing for missing or empty storage", () => {
    expect(parseOutbox(null)).toEqual([]);
    expect(parseOutbox(JSON.stringify({}))).toEqual([]);
  });
});
