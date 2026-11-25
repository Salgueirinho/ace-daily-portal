import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
import { gameProbe, observePresence, type PresenceState, runProbe, startPresence } from "../src/server/presence.ts";

const fresh = (startedAt = 0): PresenceState => ({ startedAt, seen: false, misses: 0 });
const options = { graceMs: 1000, missesBeforeQuit: 2 };

describe("observePresence", () => {
  test("never quits before the game has been seen", () => {
    let state = fresh();
    for (let i = 0; i < 5; i += 1) {
      const decision = observePresence(state, false, 5000 + i * 1000, options);
      expect(decision.quit).toBe(false);
      state = decision.state;
    }
    expect(state.seen).toBe(false);
  });

  test("a sighting resets the misses", () => {
    let state: PresenceState = { startedAt: 0, seen: true, misses: 1 };
    state = observePresence(state, true, 5000, options).state;
    expect(state).toEqual({ startedAt: 0, seen: true, misses: 0 });
    expect(observePresence(state, false, 6000, options).quit).toBe(false);
  });

  test("requires the grace period and consecutive misses", () => {
    const seen: PresenceState = { startedAt: 0, seen: true, misses: 0 };

    const early = observePresence(seen, false, 500, options);
    expect(early.quit).toBe(false);
    expect(early.state.misses).toBe(1);

    const first = observePresence(seen, false, 2000, options);
    expect(first.quit).toBe(false);

    const second = observePresence(first.state, false, 3000, options);
    expect(second.quit).toBe(true);
  });

  test("an unknown answer changes nothing", () => {
    const seen: PresenceState = { startedAt: 0, seen: true, misses: 1 };
    expect(observePresence(seen, null, 5000, options)).toEqual({ state: seen, quit: false });
  });
});

describe("gameProbe", () => {
  test("Windows looks for processes under the game folder", () => {
    const probe = gameProbe("win32", "C:\\Games\\Assetto Corsa EVO")!;
    expect(probe).not.toBeNull();
    expect(probe.command[0]).toBe("powershell.exe");
    expect(probe.command.join(" ")).toContain("C:\\Games\\Assetto Corsa EVO");
    expect(probe.command.join(" ")).toContain("OrdinalIgnoreCase");
    expect(probe.running(0, "running\r\n")).toBe(true);
    expect(probe.running(0, "")).toBe(false);
  });

  test("Windows paths use backslashes and end the folder name", () => {
    for (const dir of ["C:/Games/Assetto Corsa EVO", "C:\\Games\\Assetto Corsa EVO\\"]) {
      expect(gameProbe("win32", dir)!.command.at(-1)).toContain("StartsWith('C:\\Games\\Assetto Corsa EVO\\',");
    }
  });

  test.if(process.platform === "win32")(
    "the Windows probe finds a running process",
    async () => {
      const own = gameProbe("win32", dirname(process.execPath).replace(/\\/g, "/"))!;
      const found = await runProbe(own, 30_000);
      expect(own.running(found.code, found.stdout)).toBe(true);

      const none = gameProbe("win32", "C:/No Such Game")!;
      const missing = await runProbe(none, 30_000);
      expect(missing.code).toBe(0);
      expect(none.running(missing.code, missing.stdout)).toBe(false);
    },
    60_000,
  );

  test("a probe that cannot run or never answers is unknown", async () => {
    expect((await runProbe({ command: ["no-such-binary-dp"], running: () => true })).code).toBe(-1);
    const slow = { command: [process.execPath, "-e", "await Bun.sleep(20000)"], running: () => true };
    expect((await runProbe(slow, 300)).code).toBe(-1);
  });

  test("Windows without a game folder has no probe", () => {
    expect(gameProbe("win32", null)).toBeNull();
  });

  test("Linux matches Proton's prefix in a command line", () => {
    const probe = gameProbe("linux", null)!;
    expect(probe.command[0]).toBe("pgrep");
    expect(probe.command[2]).toBe("compatdata/3058630");
    expect(probe.running(0, "")).toBe(true);
    expect(probe.running(1, "")).toBe(false);
  });

  test("Linux escapes a game folder used as a pattern", () => {
    const probe = gameProbe("linux", "/games/Assetto Corsa EVO (beta)")!;
    expect(probe.command[2]).toContain("Assetto Corsa EVO \\(beta\\)");
    expect(probe.command[2]).toContain("compatdata/3058630");
  });

  test("other platforms have no probe", () => {
    expect(gameProbe("darwin", "/Applications/ACE")).toBeNull();
  });
});

describe("startPresence", () => {
  test("polls, waits for a sighting, then quits once the game is gone", async () => {
    const answers = ["running", "running", "", ""];
    let index = 0;
    let quit = false;

    const handle = startPresence({
      probe: { command: ["probe"], running: (code) => code === 0 },
      run: () => ({ code: index < answers.length && answers[index++] ? 0 : 1, stdout: "" }),
      pollMs: 5,
      graceMs: 0,
      missesBeforeQuit: 1,
      onQuit: () => {
        quit = true;
      },
    })!;

    expect(handle).not.toBeNull();
    for (let i = 0; i < 100 && !quit; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    handle.stop();
    expect(quit).toBe(true);
    expect(handle.sawGame()).toBe(true);
  });

  test("a slow probe never overlaps itself, and stop() wins over a late answer", async () => {
    let active = 0;
    let peak = 0;
    let quit = false;
    const handle = startPresence({
      probe: { command: ["probe"], running: () => false },
      run: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Bun.sleep(30);
        active -= 1;
        return { code: 0, stdout: "" };
      },
      pollMs: 5,
      graceMs: 0,
      missesBeforeQuit: 1,
      onQuit: () => {
        quit = true;
      },
    })!;
    await Bun.sleep(80);
    handle.stop();
    await Bun.sleep(60);
    expect(peak).toBe(1);
    expect(quit).toBe(false);
  });

  test("returns null without a probe instead of guessing", () => {
    const logs: string[] = [];
    expect(startPresence({ probe: null, onQuit: () => undefined, log: (m) => logs.push(m) })).toBeNull();
    expect(logs[0]).toContain("cannot tell");
  });
});
