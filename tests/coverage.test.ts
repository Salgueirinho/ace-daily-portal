import { describe, expect, test } from "bun:test";
import { checkCoverage, parseLcov } from "../src/scripts/coverage.ts";

const LCOV = `TN:
SF:src/server/acevo.ts
FNF:10
FNH:5
DA:1,1
DA:2,0
LF:100
LH:60
end_of_record
TN:
SF:/abs/path/src/server/bridge.ts
LF:50
LH:10
end_of_record
`;

describe("parseLcov", () => {
  test("reads each file's line totals", () => {
    expect(parseLcov(LCOV)).toEqual([
      { file: "src/server/acevo.ts", lines: 100, hit: 60 },
      { file: "/abs/path/src/server/bridge.ts", lines: 50, hit: 10 },
    ]);
  });

  test("reads Windows paths", () => {
    const records = parseLcov("SF:src\\server\\acevo.ts\r\nLF:10\r\nLH:9\r\nend_of_record\r\n");
    expect(records).toEqual([{ file: "src/server/acevo.ts", lines: 10, hit: 9 }]);
    expect(checkCoverage(records, { "src/server/acevo.ts": 80 }).ok).toBe(true);
  });

  test("ignores an incomplete record", () => {
    expect(parseLcov("SF:src/x.ts\nLF:10\n")).toEqual([]);
  });
});

describe("checkCoverage", () => {
  test("passes files at or above their floor, including an absolute path", () => {
    const result = checkCoverage(parseLcov(LCOV), {
      "src/server/acevo.ts": 60,
      "src/server/bridge.ts": 20,
    });

    expect(result.ok).toBe(true);
    expect(result.rows.map((row) => row.percent)).toEqual([60, 20]);
  });

  test("fails a file below its floor and names it", () => {
    const result = checkCoverage(parseLcov(LCOV), { "src/server/acevo.ts": 61 });

    expect(result.ok).toBe(false);
    expect(result.rows[0]).toEqual({
      file: "src/server/acevo.ts",
      percent: 60,
      min: 61,
      found: true,
      ok: false,
    });
  });

  test("a missing file is a failure, not a silent pass", () => {
    const result = checkCoverage(parseLcov(LCOV), { "src/server/gone.ts": 1 });

    expect(result.ok).toBe(false);
    expect(result.rows[0].found).toBe(false);
    expect(result.rows[0].percent).toBe(0);
  });
});
