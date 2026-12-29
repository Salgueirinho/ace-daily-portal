import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { thumbAllowed, thumbCache, thumbName } from "../src/server/thumbs.ts";

const PIC = "https://cdn.thesimgrid.com/lkp98bnntbfn2a9byzixs95hnasl";
const image = (type = "image/jpeg") => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": type } });

function setup(respond: (url: string) => Response, before?: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "dp-thumbs-"));
  before?.(dir);
  const calls: string[] = [];
  let saved = 0;
  const cache = thumbCache(dir, {
    fetcher: async (url) => {
      calls.push(url);
      return respond(url);
    },
    onSaved: () => saved++,
    log: () => {},
  });
  return { dir, calls, cache, saved: () => saved };
}

const settle = () => new Promise((r) => setTimeout(r, 10));

describe("race pictures", () => {
  test("only https pictures from acevo.gg's CDN", () => {
    expect(thumbAllowed(PIC)).toBe(true);
    expect(thumbAllowed("http://cdn.thesimgrid.com/x")).toBe(false);
    expect(thumbAllowed("https://example.com/x.jpg")).toBe(false);
    expect(thumbAllowed("")).toBe(false);
    expect(thumbAllowed(undefined)).toBe(false);
  });

  test("downloads a missing picture once, then reports its path", async () => {
    const t = setup(() => image());
    expect(t.cache.sync([{ id: "a", thumbnail: PIC }])).toEqual({});
    expect(t.cache.sync([{ id: "a", thumbnail: PIC }])).toEqual({}); // still downloading
    await settle();
    expect(t.calls).toEqual([PIC]);
    expect(t.saved()).toBe(1);
    expect(t.cache.sync([{ id: "a", thumbnail: PIC }])).toEqual({ a: `dailyportal-live/thumbs/${thumbName(PIC)}.jpg` });
    expect(t.calls.length).toBe(1);
  });

  test("refuses other file types and does not retry at once", async () => {
    const t = setup(() => image("image/webp"));
    t.cache.sync([{ id: "a", thumbnail: PIC }]);
    await settle();
    t.cache.sync([{ id: "a", thumbnail: PIC }]);
    await settle();
    expect(t.calls.length).toBe(1);
    expect(existsSync(join(t.dir, "thumbs"))).toBe(false);
  });

  test("deletes pictures no race uses, unless the list is empty", async () => {
    const t = setup(
      () => image(),
      (dir) => {
        mkdirSync(join(dir, "thumbs"));
        writeFileSync(join(dir, "thumbs", "old.jpg"), "x");
      },
    );
    const old = join(t.dir, "thumbs", "old.jpg");
    t.cache.sync([]);
    expect(existsSync(old)).toBe(true);
    t.cache.sync([{ id: "a", thumbnail: PIC }]);
    expect(existsSync(old)).toBe(false);
  });

  test("a picture that cannot be deleted is tried again and breaks nothing", () => {
    // A folder in its place: deleting it fails like a file the game holds open.
    const t = setup(
      () => image(),
      (dir) => mkdirSync(join(dir, "thumbs", "old.jpg"), { recursive: true }),
    );
    const old = join(t.dir, "thumbs", "old.jpg");
    expect(t.cache.sync([{ id: "a", thumbnail: PIC }])).toEqual({});
    expect(existsSync(old)).toBe(true);
    rmdirSync(old);
    writeFileSync(old, "x");
    t.cache.sync([{ id: "a", thumbnail: PIC }]);
    expect(existsSync(old)).toBe(false);
  });
});
