/**
 * One-click update: download the release's exe, check it against the published SHA-256, and put
 * it where Steam starts the companion. A running copy is swapped the Windows way (see replaceExe):
 * the new version starts the next time the game and the companion are opened.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceExe } from "./setup.ts";
import { type Fetcher, REPO, type UpdateInfo } from "./version.ts";

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;
/** The exe carries the whole Bun runtime: about 110 MB today. */
const MAX_EXE_BYTES = 300 * 1024 * 1024;
const MAX_SUMS_BYTES = 64 * 1024;
/** Only a download that stops is given up on: a slow connection may take as long as it needs. */
const STALL_MS = 30_000;
const EXE_NAME = "DailyPortal.exe";
const SUMS_NAME = "SHA256SUMS.txt";

/** Address of a file attached to one of our releases. Only plain version numbers reach it. */
export function assetUrl(latest: string, name: string): string {
  if (!RELEASE_VERSION.test(latest)) throw new Error(`not a release version: ${latest}`);
  return `https://github.com/${REPO}/releases/download/v${latest}/${name}`;
}

/** The SHA-256 for `name` in SHA256SUMS.txt (lowercase hex), or null when it is not listed. */
export function checksumFor(sums: string, name: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (match && match[2].trim() === name) return match[1].toLowerCase();
  }
  return null;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** How much of a download is in, from 0 to 100. */
export type OnProgress = (percent: number) => void;

/** Download at most `maxBytes`, giving up when nothing arrives for `stallMs`. */
export async function download(
  url: string,
  maxBytes: number,
  fetchImpl: Fetcher = fetch,
  stallMs = STALL_MS,
  onProgress?: OnProgress,
): Promise<Uint8Array> {
  const controller = new AbortController();
  const inTime = async <T>(step: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the download stopped. Check your connection and try again")), stallMs);
    });
    try {
      return await Promise.race([step, stalled]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const response = await inTime(fetchImpl(url, { signal: controller.signal }));
    // A release made on GitHub is public some minutes before its files are built and attached.
    if (response.status === 404) throw new Error("its files are not on GitHub yet. Try again in a few minutes");
    if (!response.ok) throw new Error(`download failed (${response.status})`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const total = Number(response.headers.get("content-length"));
    const reader = response.body?.getReader();
    while (reader) {
      const { done, value } = await inTime(reader.read());
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error("the update is larger than expected");
      chunks.push(value);
      if (total > 0) onProgress?.(Math.min(100, Math.floor((size / total) * 100)));
    }
    return new Uint8Array(Buffer.concat(chunks, size));
  } finally {
    controller.abort();
  }
}

/**
 * Download, verify and install `info` at `target` (the installed exe). Resolves with whether the
 * old copy was still running, in which case it is only swapped for real after it exits.
 */
export async function installUpdate(
  info: UpdateInfo,
  target: string,
  fetchImpl: Fetcher = fetch,
  onProgress?: OnProgress,
): Promise<{ deferred: boolean }> {
  const sums = await download(assetUrl(info.latest, SUMS_NAME), MAX_SUMS_BYTES, fetchImpl);
  const expected = checksumFor(new TextDecoder().decode(sums), EXE_NAME);
  if (!expected) throw new Error(`the release has no checksum for ${EXE_NAME}`);
  const exe = await download(assetUrl(info.latest, EXE_NAME), MAX_EXE_BYTES, fetchImpl, STALL_MS, onProgress);
  if (sha256(exe) !== expected) throw new Error("the downloaded update did not match its checksum");
  const dir = mkdtempSync(join(tmpdir(), "ace-daily-portal-update-"));
  try {
    const file = join(dir, EXE_NAME);
    writeFileSync(file, exe);
    return { deferred: replaceExe(file, target) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
