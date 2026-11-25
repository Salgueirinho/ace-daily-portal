import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  companionExe,
  ensureInstalledExe,
  installedExePath,
  refreshInstalledExe,
} from "../src/server/installed-exe.ts";
import type { LaunchContext } from "../src/server/launch-options.ts";
import {
  backupPath,
  readLaunchOptions,
  replaceLaunchOptions,
  steamAccounts,
  steamRunning,
  writeLaunchOptions,
} from "../src/server/steam-config.ts";
import {
  addSteamLaunch,
  declineSteamLaunch,
  isSkip,
  offerSteamLaunch,
  readState,
  removeSteamLaunch,
  type SteamEnvironment,
  windowsSteamLaunch,
} from "../src/server/steam-launch.ts";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "dp-steam-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const VITA = '"C:\\Users\\me\\VitaCorsa\\VitaCorsa.Starter.exe" %command%';

/** Synthetic, but shaped like the real file: two "apps" sections, escapes, braces in strings. */
function vdf(options: string | null, eol = "\n"): string {
  const escaped = options?.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    '"UserLocalConfigStore"',
    "{",
    '\t"friends"',
    "\t{",
    '\t\t"PersonaName"\t\t"Gonçalo {✓}"',
    "\t}",
    '\t"Software"',
    "\t{",
    '\t\t"Valve"',
    "\t\t{",
    '\t\t\t"Steam"',
    "\t\t\t{",
    '\t\t\t\t"apps"',
    "\t\t\t\t{",
    '\t\t\t\t\t"805550"',
    "\t\t\t\t\t{",
    '\t\t\t\t\t\t"LaunchOptions"\t\t"-other"',
    "\t\t\t\t\t}",
    '\t\t\t\t\t"3058630"',
    "\t\t\t\t\t{",
    '\t\t\t\t\t\t"cloud"',
    "\t\t\t\t\t\t{",
    '\t\t\t\t\t\t\t"LaunchOptions"\t\t"decoy"',
    "\t\t\t\t\t\t}",
    ...(options === null ? [] : [`\t\t\t\t\t\t"LaunchOptions"\t\t"${escaped}"`]),
    '\t\t\t\t\t\t"LastPlayed"\t\t"1795627401"',
    "\t\t\t\t\t}",
    "\t\t\t\t}",
    "\t\t\t}",
    "\t\t}",
    "\t}",
    '\t"apps"',
    "\t{",
    '\t\t"3058630"',
    "\t\t{",
    '\t\t\t"LaunchOptions"\t\t"wrong section"',
    "\t\t}",
    "\t}",
    String.raw`	"json"		"{\"a\":[\"C:\\x\\\"]}"`,
    "}",
    "",
  ].join(eol);
}

describe("localconfig.vdf", () => {
  test("reads the game's own options, not a look-alike", () => {
    expect(readLaunchOptions(vdf(VITA))).toBe(VITA);
    expect(readLaunchOptions(vdf(null))).toBe("");
    expect(readLaunchOptions('"UserLocalConfigStore"\n{\n}\n')).toBeNull();
  });

  test("changes exactly one value and keeps every other byte", () => {
    for (const eol of ["\n", "\r\n"]) {
      const before = vdf(VITA, eol);
      const value = `cmd /c start "" /min "C:\\Ação\\DailyPortal.exe" "--steam" & ${VITA}`;
      const after = replaceLaunchOptions(before, value);
      expect(readLaunchOptions(after)).toBe(value);
      expect(replaceLaunchOptions(after, VITA)).toBe(before);
    }
  });

  test("adds a missing key and removes it again without a trace", () => {
    for (const eol of ["\n", "\r\n"]) {
      const before = vdf(null, eol);
      const after = replaceLaunchOptions(before, "%command% -x");
      expect(readLaunchOptions(after)).toBe("%command% -x");
      expect(after).toContain(`${eol}\t\t\t\t\t\t"LaunchOptions"\t\t"%command% -x"${eol}`);
      expect(replaceLaunchOptions(after, "")).toBe(before);
    }
  });

  test("refuses files it does not fully understand", () => {
    for (const broken of ['"a"\n{\n', '"a" { "b" } }', '"a" "unterminated', "a b", '"a" { { } }']) {
      expect(() => readLaunchOptions(broken)).toThrow();
    }
    expect(() => replaceLaunchOptions('"UserLocalConfigStore"\n{\n}\n', "x")).toThrow("not in this Steam account");
    expect(() => replaceLaunchOptions(vdf(VITA), "two\nlines")).toThrow("one line");
  });
});

function steam(accounts: Record<string, string>, latest = "100"): string {
  const dir = tempDir();
  mkdirSync(join(dir, "config"));
  const user = (id: string) =>
    `\t"${76561197960265728n + BigInt(id)}"\n\t{\n\t\t"PersonaName"\t\t"Driver ${id}"\n\t\t"AutoLogin"\t\t"${id === latest ? 1 : 0}"\n\t\t"timestamp"\t\t"${id}"\n\t}\n`;
  writeFileSync(join(dir, "config", "loginusers.vdf"), `"users"\n{\n${Object.keys(accounts).map(user).join("")}}\n`);
  for (const [id, text] of Object.entries(accounts)) {
    mkdirSync(join(dir, "userdata", id, "config"), { recursive: true });
    writeFileSync(join(dir, "userdata", id, "config", "localconfig.vdf"), text);
  }
  return dir;
}
const configFile = (dir: string, id = "100") => join(dir, "userdata", id, "config", "localconfig.vdf");
const optionsIn = (dir: string, id = "100") => readLaunchOptions(readFileSync(configFile(dir, id), "utf-8"));

describe("steamAccounts", () => {
  test("lists accounts with the game, last sign-in first, and skips unreadable ones", () => {
    const dir = steam(
      { "100": vdf(VITA), "900": vdf(null), "200": '"UserLocalConfigStore"\n{\n}\n', "300": "broken {" },
      "100",
    );
    mkdirSync(join(dir, "userdata", "anonymous"));
    const accounts = steamAccounts(dir);
    expect(accounts.map((a) => [a.id, a.name, a.launchOptions])).toEqual([
      ["100", "Driver 100", VITA],
      ["900", "Driver 900", ""],
    ]);
    expect(steamAccounts(tempDir())).toEqual([]);
  });
});

describe("writeLaunchOptions", () => {
  const write = (file: string, running = false, expected = VITA) =>
    writeLaunchOptions(file, { expected, value: "new %command%", running: () => running });

  test("writes, keeps a backup and leaves no temporary file", () => {
    const file = configFile(steam({ "100": vdf(VITA) }));
    write(file);
    expect(readLaunchOptions(readFileSync(file, "utf-8"))).toBe("new %command%");
    expect(readFileSync(backupPath(file), "utf-8")).toBe(vdf(VITA));
    expect(existsSync(`${file}.dailyportal.tmp`)).toBe(false);
  });

  test("changes nothing while Steam runs, or when the options moved on", () => {
    const file = configFile(steam({ "100": vdf(VITA) }));
    expect(() => write(file, true)).toThrow("Steam is running");
    expect(existsSync(backupPath(file))).toBe(false); // a refusal leaves no trace
    expect(() => write(file, false, "something else")).toThrow("changed in the meantime");
    expect(readFileSync(file, "utf-8")).toBe(vdf(VITA));
    expect(existsSync(`${file}.dailyportal.tmp`)).toBe(false);
  });

  test("notices Steam saving the file at the last moment", () => {
    const file = configFile(steam({ "100": vdf(VITA) }));
    let checks = 0;
    const racing = () => {
      checks += 1;
      if (checks === 2) writeFileSync(file, vdf("-changed"));
      return false;
    };
    expect(() => writeLaunchOptions(file, { expected: VITA, value: "x", running: racing })).toThrow("meantime");
    expect(readFileSync(file, "utf-8")).toBe(vdf("-changed"));
  });

  test("notices Steam starting at the last moment", () => {
    const file = configFile(steam({ "100": vdf(VITA) }));
    let checks = 0;
    const starting = () => ++checks > 1;
    expect(() => writeLaunchOptions(file, { expected: VITA, value: "x", running: starting })).toThrow("running");
    expect(readFileSync(file, "utf-8")).toBe(vdf(VITA));
    expect(existsSync(`${file}.dailyportal.tmp`)).toBe(false);
  });

  test("refuses a file that is not UTF-8", () => {
    const file = configFile(steam({ "100": vdf(VITA) }));
    const bytes = Buffer.concat([readFileSync(file), Buffer.from([0xff, 0xfe])]);
    writeFileSync(file, bytes);
    expect(() => write(file)).toThrow("not UTF-8");
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });
});

test("a Steam in another folder is not the one being edited", () => {
  expect(steamRunning(tempDir())).toBe(process.platform !== "win32");
}, 20_000);

const context = (program: string): LaunchContext => ({ command: [program, "--steam"] });
const EXE = "C:\\Data\\DailyPortal.exe";
const PREFIX = `"${EXE}" --steam-run `;

function environment(dir: string | null, running = () => false): SteamEnvironment & { lines: string[] } {
  const lines: string[] = [];
  return { dir, dataDir: tempDir(), running, log: (line) => lines.push(line), lines };
}

function offer(env: SteamEnvironment, answer: boolean, readLine: () => string | null = () => "s") {
  let asked = 0;
  const result = offerSteamLaunch({
    ask: () => {
      asked += 1;
      return answer;
    },
    readLine,
    sleep: () => undefined,
    env,
    install: () => EXE,
    context,
    program: EXE,
  });
  return { result, asked };
}

describe("setup's question", () => {
  test("yes adds the companion in front of VitaCorsa, and asks only once", () => {
    const dir = steam({ "100": vdf(VITA), "900": vdf("-other") });
    const env = environment(dir);
    expect(offer(env, true)).toEqual({ result: "added", asked: 1 });
    expect(optionsIn(dir)).toBe(PREFIX + VITA);
    expect(optionsIn(dir, "900")).toBe("-other"); // only the signed-in account
    expect(env.lines.join("\n")).toContain("Driver 100");
    expect(env.lines.join("\n")).toContain(PREFIX + VITA); // shown before it was asked
    expect(offer(env, true)).toEqual({ result: "done", asked: 0 });
  });

  test("no changes nothing and is remembered", () => {
    const dir = steam({ "100": vdf(VITA) });
    const env = environment(dir);
    expect(offer(env, false)).toEqual({ result: "skipped", asked: 1 });
    expect(offer(env, true)).toEqual({ result: "skipped", asked: 0 });
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(VITA));
    expect(existsSync(backupPath(configFile(dir)))).toBe(false);
  });

  test("waits for Steam to close, and picks up what it saved while closing", () => {
    const dir = steam({ "100": vdf(VITA) });
    let running = true;
    const env = environment(dir, () => running);
    const { result } = offer(env, true, () => {
      running = false;
      writeFileSync(configFile(dir), vdf(`${VITA} -late`));
      return null; // what Bun's prompt() returns for a plain Enter
    });
    expect(result).toBe("added");
    expect(optionsIn(dir)).toBe(`${PREFIX}${VITA} -late`);
  });

  test("Enter goes on, only s skips", () => {
    for (const answer of [null, "", " ", "y", "ok"]) expect(isSkip(answer)).toBe(false);
    for (const answer of ["s", "S", " skip"]) expect(isSkip(answer)).toBe(true);
  });

  test("Enter pressed while Steam is still closing waits for it", () => {
    const dir = steam({ "100": vdf(VITA) });
    let checks = 0;
    let prompts = 0;
    const env = environment(dir, () => ++checks < 8);
    const { result } = offer(env, true, () => {
      prompts += 1;
      return null;
    });
    expect(result).toBe("added");
    expect(prompts).toBe(1);
    expect(env.lines.join("\n")).toContain("Waiting for Steam to close");
    expect(optionsIn(dir)).toBe(PREFIX + VITA);
  });

  test("a Steam that never closes, with nobody answering, does not hang setup", () => {
    const dir = steam({ "100": vdf(VITA) });
    expect(
      offer(
        environment(dir, () => true),
        true,
        () => null,
      ).result,
    ).toBe("postponed");
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(VITA));
  });

  test("skipping the wait shows the line and asks again next time", () => {
    const dir = steam({ "100": vdf(VITA) });
    const env = environment(dir, () => true);
    expect(offer(env, true).result).toBe("postponed");
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(VITA));
    expect(env.lines.at(-1)).toContain(PREFIX + VITA);
    expect(offer(env, true).asked).toBe(1);
  });

  test("stays quiet without Steam, or when the options need a person", () => {
    expect(offer(environment(null), true)).toEqual({ result: "skipped", asked: 0 });
    const dir = steam({ "100": vdf("%command% %command%") });
    expect(offer(environment(dir), true)).toEqual({ result: "skipped", asked: 0 });
    expect(optionsIn(dir)).toBe("%command% %command%");
  });

  test("a failure reports it and leaves Steam's file alone", () => {
    const dir = steam({ "100": vdf(VITA) });
    const env = environment(dir);
    const result = offerSteamLaunch({
      ask: () => true,
      readLine: () => "s",
      env,
      install: () => {
        throw new Error("disk full");
      },
      context,
      program: EXE,
    });
    expect(result).toBe("failed");
    expect(env.lines.join("\n")).toContain("disk full");
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(VITA));
  });
});

describe("--steam-launch", () => {
  const run = (action: "print" | "write" | "remove", env: SteamEnvironment, program = EXE) =>
    windowsSteamLaunch(action, env, () => program, context);

  test("write, then remove, restores the file byte for byte", () => {
    for (const original of [VITA, "-novid", null]) {
      const dir = steam({ "100": vdf(original) });
      const env = environment(dir);
      expect(run("write", env)).toBe(0);
      expect(optionsIn(dir)).toStartWith(PREFIX);
      expect(run("write", env)).toBe(0);
      expect(run("remove", env)).toBe(0);
      expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(original));
      expect(readState(env.dataDir).declined).toBe(true); // not offered again
    }
  });

  test("remove keeps later edits and works on a pasted line", () => {
    const pasted = steam({ "100": vdf(PREFIX + VITA) });
    expect(removeSteamLaunch(environment(pasted))).toEqual({ changed: 1, errors: [] });
    expect(optionsIn(pasted)).toBe(VITA);

    const edited = steam({ "100": vdf("-novid") });
    const env = environment(edited);
    run("write", env);
    writeFileSync(configFile(edited), vdf(`${PREFIX}%command% -novid -extra`));
    expect(run("remove", env)).toBe(0);
    expect(optionsIn(edited)).toBe("%command% -novid -extra");
  });

  test("moving the exe updates our part and still restores the original", () => {
    const dir = steam({ "100": vdf("-novid") });
    const env = environment(dir);
    run("write", env, "C:\\Old\\DailyPortal.exe");
    run("write", env);
    expect(optionsIn(dir)).toBe(`${PREFIX}%command% -novid`);
    run("remove", env);
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf("-novid"));
  });

  test("a line saved by an earlier version becomes the one without a cmd window", () => {
    const old = `cmd /c start "" /min "${EXE}" "--steam" & ${VITA}`;
    const dir = steam({ "100": vdf(old) });
    const env = environment(dir);
    expect(run("write", env)).toBe(0);
    expect(optionsIn(dir)).toBe(PREFIX + VITA);
    run("remove", env);
    expect(optionsIn(dir)).toBe(VITA);
  });

  test("with Steam running it changes nothing and prints the combined line", () => {
    const dir = steam({ "100": vdf(VITA) });
    const env = environment(dir, () => true);
    expect(run("write", env)).toBe(1);
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(VITA));
    expect(env.lines).toContain(PREFIX + VITA);
    writeFileSync(configFile(dir), vdf(PREFIX + VITA));
    expect(run("remove", env)).toBe(1);
    expect(optionsIn(dir)).toBe(PREFIX + VITA);
  });

  test("print never writes", () => {
    const dir = steam({ "100": vdf(VITA) });
    const env = environment(dir);
    expect(run("print", env)).toBe(0);
    expect(env.lines.some((line) => line.endsWith(VITA))).toBe(true);
    expect(readFileSync(configFile(dir), "utf-8")).toBe(vdf(VITA));
  });
});

describe("the setup page's Steam switch", () => {
  test("adds, refuses while Steam runs, and remembers a no", () => {
    const dir = steam({ "100": vdf(VITA) });
    let running = true;
    const env = environment(dir, () => running);
    let installs = 0;
    const install = () => {
      installs += 1;
      return EXE;
    };
    const add = () => addSteamLaunch(env, install, context);
    expect(add()).toEqual({ ok: false, error: "Close Steam first (Steam > Exit)." });
    expect(installs).toBe(0);
    running = false;
    expect(add()).toEqual({ ok: true });
    expect(optionsIn(dir)).toBe(PREFIX + VITA);
    expect(add()).toEqual({ ok: true }); // already there

    expect(addSteamLaunch(environment(null), () => EXE, context).error).toContain("not found");
    const odd = steam({ "100": vdf("%command% %command%") });
    expect(addSteamLaunch(environment(odd), () => EXE, context).error).toContain("left alone");

    declineSteamLaunch(env.dataDir);
    expect(readState(env.dataDir).declined).toBe(true);
    expect(readState(env.dataDir).accounts).toBeDefined(); // the undo information survives
  });
});

describe("the exe's fixed place", () => {
  const setup = () => {
    const dir = tempDir();
    const current = join(tempDir(), "DailyPortal (1).exe");
    writeFileSync(current, "new build");
    return { dir, current, platform: "win32" as const, compiled: true, version: "0.9.0" };
  };

  test("copies the download once and points there", () => {
    const options = setup();
    const target = installedExePath(options.dir);
    expect(companionExe(options)).toBe(options.current);
    expect(ensureInstalledExe(options)).toBe(target);
    expect(readFileSync(target, "utf-8")).toBe("new build");
    expect(companionExe(options)).toBe(target);
    expect(ensureInstalledExe({ ...options, current: target })).toBe(target);
    expect(existsSync(`${target}.part`) || existsSync(`${target}.old`)).toBe(false);
  });

  test("replaces an older or broken copy, never a newer one", () => {
    for (const [existing, expected] of [
      ["0.8.0", "new build"],
      [null, "new build"],
      ["0.9.0", "new build"],
      ["0.10.0", "old copy"],
    ] as const) {
      const options = { ...setup(), versionOf: () => existing };
      const target = installedExePath(options.dir);
      writeFileSync(target, "old copy");
      refreshInstalledExe(options);
      expect(readFileSync(target, "utf-8")).toBe(expected);
    }
  });

  test("a development build always goes there, and any release replaces it", () => {
    const dev = { ...setup(), version: "0.0.0", versionOf: () => "0.10.0" };
    writeFileSync(installedExePath(dev.dir), "old copy");
    expect(readFileSync(ensureInstalledExe(dev), "utf-8")).toBe("new build");

    const release = { ...setup(), version: "0.1.0", versionOf: () => "0.0.0" };
    writeFileSync(installedExePath(release.dir), "old copy");
    expect(readFileSync(ensureInstalledExe(release), "utf-8")).toBe("new build");
  });

  test("does nothing uninvited, or outside the packaged Windows exe", () => {
    const options = setup();
    refreshInstalledExe(options);
    expect(existsSync(installedExePath(options.dir))).toBe(false);
    for (const other of [{ compiled: false }, { platform: "linux" as const }]) {
      expect(ensureInstalledExe({ ...options, ...other })).toBe(options.current);
      expect(existsSync(installedExePath(options.dir))).toBe(false);
    }
  });
});
