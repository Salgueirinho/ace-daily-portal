import { describe, expect, test } from "bun:test";
import { cacheIdentity, clipboardBytes, clipboardCommands, parseCachedRaces } from "../src/server/api.ts";

const NOW = Date.parse("2026-11-23T19:00:00Z");

function doc(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1,
    who: "anonymous",
    at: NOW - 60_000,
    races: [
      {
        id: "acevo-27217-301166",
        series: "GT4 Super Sprint",
        startTime: "2026-11-23T19:20:00.000Z",
      },
    ],
    ...overrides,
  });
}

describe("parseCachedRaces", () => {
  test("reads a recent list for the same identity", () => {
    const cached = parseCachedRaces(doc(), "anonymous", NOW);

    expect(cached?.at).toBe(NOW - 60_000);
    expect(cached?.races.map((race) => race.id)).toEqual(["acevo-27217-301166"]);
  });

  test("rejects another identity: registration state must not leak between users", () => {
    expect(parseCachedRaces(doc(), "someone-elses-cookies", NOW)).toBeNull();
  });

  test("rejects stale, future-dated and malformed files", () => {
    expect(parseCachedRaces(doc({ at: NOW - 7 * 60 * 60_000 }), "anonymous", NOW)).toBeNull();
    expect(parseCachedRaces(doc({ at: NOW + 5 * 60_000 }), "anonymous", NOW)).toBeNull();
    expect(parseCachedRaces("not json", "anonymous", NOW)).toBeNull();
    expect(parseCachedRaces(doc({ v: 2 }), "anonymous", NOW)).toBeNull();
    expect(parseCachedRaces(doc({ races: "nope" }), "anonymous", NOW)).toBeNull();
  });

  test("allows a small clock skew", () => {
    expect(parseCachedRaces(doc({ at: NOW + 30_000 }), "anonymous", NOW)).not.toBeNull();
  });

  test("drops unusable races and treats an all-invalid file as corrupt", () => {
    const mixed = parseCachedRaces(
      doc({
        races: [{ id: "ok", series: "GT4", startTime: "2026-11-23T19:20:00.000Z" }, { id: 42 }, null],
      }),
      "anonymous",
      NOW,
    );
    expect(mixed?.races.map((race) => race.id)).toEqual(["ok"]);

    expect(parseCachedRaces(doc({ races: [{ id: 42 }, null] }), "anonymous", NOW)).toBeNull();
  });

  test("accepts an explicitly empty list", () => {
    expect(parseCachedRaces(doc({ races: [] }), "anonymous", NOW)).toEqual({ at: NOW - 60_000, races: [] });
  });
});

describe("cacheIdentity", () => {
  test("never writes the cookie string to disk", () => {
    const key = cacheIdentity("_dino_session=secret; remember_user_token=also-secret");

    expect(key).not.toContain("secret");
    expect(key).toBe(cacheIdentity("_dino_session=secret; remember_user_token=also-secret"));
    expect(key).not.toBe(cacheIdentity("_dino_session=other"));
  });

  test("anonymous stays readable", () => {
    expect(cacheIdentity("anonymous")).toBe("anonymous");
  });
});

describe("clipboardBytes", () => {
  test("clip.exe gets UTF-16, everything else UTF-8", () => {
    expect(Buffer.from(clipboardBytes("✓ ç", "win32")).toString("utf16le")).toBe("✓ ç");
    expect(Buffer.from(clipboardBytes("✓ ç", "linux")).toString("utf-8")).toBe("✓ ç");
  });
});

describe("clipboardCommands", () => {
  test("uses the platform's writers", () => {
    expect(clipboardCommands("win32")).toEqual([["clip.exe"]]);
    expect(clipboardCommands("darwin")).toEqual([["pbcopy"]]);
    expect(clipboardCommands("linux")).toEqual([
      ["wl-copy"],
      ["xclip", "-selection", "clipboard"],
      ["xsel", "--clipboard", "--input"],
    ]);
  });
});
