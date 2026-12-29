/** The companion's log in the data folder, kept from growing without limit. */
import { appendFileSync, renameSync, rmSync, statSync } from "node:fs";

/** One previous log is kept beside the current one, as `<file>.1`. */
export const LOG_MAX_BYTES = 1024 * 1024;

export function appendLog(file: string, line: string, maxBytes = LOG_MAX_BYTES): void {
  try {
    if (statSync(file).size >= maxBytes) {
      const old = `${file}.1`;
      rmSync(old, { force: true });
      renameSync(file, old);
    }
  } catch {
    // no log yet, or it cannot be rotated: appending below still tells the story
  }
  appendFileSync(file, line);
}
