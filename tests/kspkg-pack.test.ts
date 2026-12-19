import { expect, test } from "bun:test";
import { FLAG_DIR, parseTable, pathHash, TABLE_SIZE } from "../src/kspkg/format.ts";
import { msvcSort, resolve } from "../src/kspkg/lookup.ts";
import { pack, packageHashes } from "../src/kspkg/pack.ts";

test("pack writes a table the reader parses back, blobs at their offsets", () => {
  const html = new TextEncoder().encode("<html></html>");
  const bytes = pack({ files: [{ path: "uiresources/DailyPortal/Page.html", data: html }] });
  const entries = parseTable(bytes.subarray(bytes.length - TABLE_SIZE));
  expect(entries.map((e) => e.path).sort()).toEqual([
    "uiresources",
    "uiresources\\dailyportal",
    "uiresources\\dailyportal\\page.html",
  ]);
  const file = entries.find((e) => !(e.flags & FLAG_DIR));
  expect(file?.hash).toBe(pathHash("uiresources\\dailyportal\\page.html"));
  expect(bytes.subarray(file?.offset, (file?.offset ?? 0) + (file?.size ?? 0))).toEqual(html);
  expect(packageHashes({ files: [{ path: "uiresources/dailyportal/page.html", data: html }] }).length).toBe(3);
});

test("the replayed sort orders by hash, on runs long enough to partition", () => {
  let seed = 7;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return BigInt(seed % 5000);
  };
  const hash = Int32Array.from({ length: 20000 }, () => Number(next()));
  const owner = Int32Array.from({ length: 20000 }, (_, i) => i);
  const before = [...hash].sort((a, b) => a - b);
  msvcSort(hash, owner);
  expect([...hash]).toEqual(before);
});

test("resolve reports which package owns a hash, and -1 for unknown ones", () => {
  const base = BigUint64Array.from([1n, 3n, 5n, 7n]);
  const mod = BigUint64Array.from([4n]);
  const answer = resolve([base, mod], [3n, 4n, 6n]);
  expect(answer.get(3n)).toBe(0);
  expect(answer.get(4n)).toBe(1);
  expect(answer.get(6n)).toBe(-1);
});
