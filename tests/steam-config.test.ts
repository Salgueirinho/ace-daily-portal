import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupPath,
  readLaunchOptions,
  replaceLaunchOptions,
  steamAccounts,
  steamRunning,
  writeLaunchOptions,
} from "../src/server/steam-config.ts";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "dp-steam-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OTHER = '"C:\\Users\\me\\Other\\Starter.exe" %command%';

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
    expect(readLaunchOptions(vdf(OTHER))).toBe(OTHER);
    expect(readLaunchOptions(vdf(null))).toBe("");
    expect(readLaunchOptions('"UserLocalConfigStore"\n{\n}\n')).toBeNull();
  });

  test("changes exactly one value and keeps every other byte", () => {
    for (const eol of ["\n", "\r\n"]) {
      const before = vdf(OTHER, eol);
      const value = `cmd /c start "" /min "C:\\Ação\\DailyPortal.exe" "--steam" & ${OTHER}`;
      const after = replaceLaunchOptions(before, value);
      expect(readLaunchOptions(after)).toBe(value);
      expect(replaceLaunchOptions(after, OTHER)).toBe(before);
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
    expect(() => replaceLaunchOptions(vdf(OTHER), "two\nlines")).toThrow("one line");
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
      { "100": vdf(OTHER), "900": vdf(null), "200": '"UserLocalConfigStore"\n{\n}\n', "300": "broken {" },
      "100",
    );
    mkdirSync(join(dir, "userdata", "anonymous"));
    const accounts = steamAccounts(dir);
    expect(accounts.map((a) => [a.id, a.name, a.launchOptions])).toEqual([
      ["100", "Driver 100", OTHER],
      ["900", "Driver 900", ""],
    ]);
    expect(steamAccounts(tempDir())).toEqual([]);
  });
});

describe("writeLaunchOptions", () => {
  const write = (file: string, running = false, expected = OTHER) =>
    writeLaunchOptions(file, { expected, value: "new %command%", running: () => running });

  test("writes, keeps a backup and leaves no temporary file", () => {
    const file = configFile(steam({ "100": vdf(OTHER) }));
    write(file);
    expect(readLaunchOptions(readFileSync(file, "utf-8"))).toBe("new %command%");
    expect(readFileSync(backupPath(file), "utf-8")).toBe(vdf(OTHER));
    expect(existsSync(`${file}.dailyportal.tmp`)).toBe(false);
  });

  test("changes nothing while Steam runs, or when the options moved on", () => {
    const file = configFile(steam({ "100": vdf(OTHER) }));
    expect(() => write(file, true)).toThrow("Steam is running");
    expect(existsSync(backupPath(file))).toBe(false); // a refusal leaves no trace
    expect(() => write(file, false, "something else")).toThrow("changed in the meantime");
    expect(readFileSync(file, "utf-8")).toBe(vdf(OTHER));
    expect(existsSync(`${file}.dailyportal.tmp`)).toBe(false);
  });

  test("notices Steam saving the file at the last moment", () => {
    const file = configFile(steam({ "100": vdf(OTHER) }));
    let checks = 0;
    const racing = () => {
      checks += 1;
      if (checks === 2) writeFileSync(file, vdf("-changed"));
      return false;
    };
    expect(() => writeLaunchOptions(file, { expected: OTHER, value: "x", running: racing })).toThrow("meantime");
    expect(readFileSync(file, "utf-8")).toBe(vdf("-changed"));
  });

  test("notices Steam starting at the last moment", () => {
    const file = configFile(steam({ "100": vdf(OTHER) }));
    let checks = 0;
    const starting = () => ++checks > 1;
    expect(() => writeLaunchOptions(file, { expected: OTHER, value: "x", running: starting })).toThrow("running");
    expect(readFileSync(file, "utf-8")).toBe(vdf(OTHER));
    expect(existsSync(`${file}.dailyportal.tmp`)).toBe(false);
  });

  test("refuses a file that is not UTF-8", () => {
    const file = configFile(steam({ "100": vdf(OTHER) }));
    const bytes = Buffer.concat([readFileSync(file), Buffer.from([0xff, 0xfe])]);
    writeFileSync(file, bytes);
    expect(() => write(file)).toThrow("not UTF-8");
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });
});

test("a Steam in another folder is not the one being edited", () => {
  expect(steamRunning(tempDir())).toBe(process.platform !== "win32");
}, 20_000);
