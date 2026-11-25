/**
 * Line-coverage ratchet for the modules where a silent branch is a real bug: the parser,
 * the in-game bridge, the updater, notifications and diagnostics. Deliberately not a
 * project-wide percentage: UI and one-shot scripts are covered by behavioural tests, and a
 * number there would reward markup noise instead of decisions.
 *
 * Read `coverage/lcov.info` (written by `bun run test:coverage`) and fail when a file drops
 * below its floor. Raising a floor after adding tests is always welcome; lowering one needs
 * a reason in the commit that does it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const COVERAGE_BUDGET: Record<string, number> = {
  "src/server/acevo.ts": 58,
  "src/server/bridge.ts": 31,
  "src/server/diagnostics.ts": 27,
  "src/server/notifications.ts": 96,
  "src/server/update-apply.ts": 84,
};

export interface FileCoverage {
  file: string;
  lines: number;
  hit: number;
}

export interface CoverageRow {
  file: string;
  percent: number;
  min: number;
  found: boolean;
  ok: boolean;
}

export function parseLcov(text: string): FileCoverage[] {
  const records: FileCoverage[] = [];
  let file = "";
  let lines = 0;
  let hit = 0;

  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("SF:")) {
      // Bun writes backslashes on Windows; the budget uses repo-style paths.
      file = line.slice(3).trim().replace(/\\/g, "/");
    } else if (line.startsWith("LF:")) {
      lines = Number(line.slice(3));
    } else if (line.startsWith("LH:")) {
      hit = Number(line.slice(3));
    } else if (line === "end_of_record" && file) {
      records.push({ file, lines, hit });
      file = "";
      lines = 0;
      hit = 0;
    }
  }
  return records;
}

export function checkCoverage(
  records: FileCoverage[],
  budget: Record<string, number> = COVERAGE_BUDGET,
): { ok: boolean; rows: CoverageRow[] } {
  const rows = Object.entries(budget).map(([file, min]) => {
    const record = records.find((r) => r.file === file || r.file.endsWith(`/${file}`));
    const percent = record && record.lines ? Math.round((record.hit / record.lines) * 1000) / 10 : 0;
    return { file, percent, min, found: Boolean(record), ok: Boolean(record) && percent >= min };
  });
  return { ok: rows.every((row) => row.ok), rows };
}

function main(): void {
  const at = process.argv.indexOf("--lcov");
  const path = at >= 0 ? process.argv[at + 1] : join(process.cwd(), "coverage", "lcov.info");

  if (!existsSync(path)) {
    console.error(`No coverage report at ${path}. Run 'bun run test:coverage' first.`);
    process.exit(1);
  }

  const { ok, rows } = checkCoverage(parseLcov(readFileSync(path, "utf-8")));
  console.log("Coverage ratchet (line coverage on decision-heavy modules)");
  for (const row of rows) {
    const mark = row.ok ? "✓" : "✗";
    const missing = row.found ? "" : " (no record; did the file move?)";
    console.log(`  ${mark} ${row.file}  ${row.percent.toFixed(1)}% (min ${row.min}%)${missing}`);
  }

  if (!ok) {
    console.error(
      "\nCoverage fell below the ratchet. Add a test for the branch, or lower the budget in the same commit with a reason.",
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
