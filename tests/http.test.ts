import { describe, expect, test } from "bun:test";
import { backoffMs, fetchWithRetry, isRetryableStatus, retryAfterMs } from "../src/server/http.ts";

function response(status: number, headers?: HeadersInit): Response {
  return new Response(status === 204 ? null : "body", { status, headers });
}

describe("retry helpers", () => {
  test("retryable statuses", () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) expect(isRetryableStatus(status)).toBe(true);
    for (const status of [200, 301, 400, 401, 403, 404, 422]) expect(isRetryableStatus(status)).toBe(false);
  });

  test("Retry-After seconds", () => {
    expect(retryAfterMs(new Headers({ "retry-after": "2" }))).toBe(2000);
    expect(retryAfterMs(new Headers({ "retry-after": "0" }))).toBe(0);
  });

  test("Retry-After HTTP date", () => {
    const now = Date.parse("2026-11-23T12:00:00Z");
    const headers = new Headers({ "retry-after": "Mon, 23 Nov 2026 12:00:05 GMT" });
    expect(retryAfterMs(headers, now)).toBe(5000);
  });

  test("missing or invalid Retry-After", () => {
    expect(retryAfterMs(new Headers())).toBeNull();
    expect(retryAfterMs(new Headers({ "retry-after": "soon" }))).toBeNull();
  });

  test("backoff grows and caps", () => {
    expect(backoffMs(0, 500, 8000, () => 0)).toBe(500);
    expect(backoffMs(1, 500, 8000, () => 0)).toBe(1000);
    expect(backoffMs(10, 500, 8000, () => 0)).toBe(8000);
  });
});

describe("fetchWithRetry", () => {
  test("retries a retryable GET and returns the first success", async () => {
    const statuses = [503, 429, 200];
    const sleeps: number[] = [];
    let calls = 0;

    const result = await fetchWithRetry(
      "https://example.test/",
      {},
      {
        fetchImpl: (async () => response(statuses[calls++])) as unknown as typeof fetch,
        sleep: async (ms) => void sleeps.push(ms),
        random: () => 0,
      },
    );

    expect(result.status).toBe(200);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  test("honours Retry-After", async () => {
    const sleeps: number[] = [];
    let calls = 0;

    await fetchWithRetry(
      "https://example.test/",
      {},
      {
        fetchImpl: (async () => {
          calls++;
          return calls === 1 ? response(429, { "retry-after": "2" }) : response(200);
        }) as unknown as typeof fetch,
        sleep: async (ms) => void sleeps.push(ms),
      },
    );

    expect(sleeps).toEqual([2000]);
  });

  test("caps a huge Retry-After instead of stalling for hours", async () => {
    const sleeps: number[] = [];
    let calls = 0;

    await fetchWithRetry(
      "https://example.test/",
      {},
      {
        maxRetryAfterMs: 5000,
        fetchImpl: (async () => {
          calls++;
          return calls === 1 ? response(429, { "retry-after": "3600" }) : response(200);
        }) as unknown as typeof fetch,
        sleep: async (ms) => void sleeps.push(ms),
      },
    );

    expect(sleeps).toEqual([5000]);
  });

  test("retries network errors", async () => {
    let calls = 0;

    const result = await fetchWithRetry(
      "https://example.test/",
      {},
      {
        fetchImpl: (async () => {
          if (++calls === 1) throw new Error("offline");
          return response(200);
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
      },
    );

    expect(result.status).toBe(200);
    expect(calls).toBe(2);
  });

  test("does not retry a POST: a second register would be a second registration", async () => {
    let calls = 0;

    const result = await fetchWithRetry(
      "https://example.test/",
      { method: "POST" },
      {
        fetchImpl: (async () => {
          calls++;
          return response(503, undefined);
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
      },
    );

    expect(result.status).toBe(503);
    expect(calls).toBe(1);
  });

  test("does not retry a non-retryable status", async () => {
    let calls = 0;

    const result = await fetchWithRetry(
      "https://example.test/",
      {},
      {
        fetchImpl: (async () => {
          calls++;
          return response(404);
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
      },
    );

    expect(result.status).toBe(404);
    expect(calls).toBe(1);
  });

  test("returns the last response after exhausting attempts", async () => {
    let calls = 0;

    const result = await fetchWithRetry(
      "https://example.test/",
      {},
      {
        attempts: 2,
        fetchImpl: (async () => {
          calls++;
          return response(503);
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
      },
    );

    expect(result.status).toBe(503);
    expect(calls).toBe(2);
  });
});
