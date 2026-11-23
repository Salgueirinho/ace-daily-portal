/**
 * HTTP helpers for acevo.gg requests. The pages are scraped, so a transient 429/5xx or a
 * dropped connection should not turn into an empty race list for the player.
 */

export interface FetchRetryOptions {
  /** Total attempts, including the first. Default 3. */
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  maxRetryAfterMs?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

const RETRYABLE_STATUS = new Set([408, 425, 429]);

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status) || status >= 500;
}

/** Retry-After as milliseconds (seconds or HTTP date), or null when absent/invalid. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const value = headers.get("retry-after");
  if (!value) return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);

  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** Exponential backoff with a little jitter; deterministic when `random` is injected. */
export function backoffMs(attempt: number, baseDelayMs = 500, maxDelayMs = 8000, random = Math.random): number {
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  return exponential + Math.floor(random() * baseDelayMs);
}

/**
 * fetch with retries for GET/HEAD only: a retried POST could register twice.
 * Network errors and 408/425/429/5xx are retried; the last response is returned as-is.
 */
export async function fetchWithRetry(
  input: string | URL | Request,
  init: RequestInit = {},
  options: FetchRetryOptions = {}
): Promise<Response> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 500;
  const maxDelayMs = options.maxDelayMs ?? 8000;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 30_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const method = (init.method ?? "GET").toUpperCase();
  const retryable = method === "GET" || method === "HEAD";

  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal =
        init.signal && typeof AbortSignal.any === "function"
          ? AbortSignal.any([init.signal, timeout])
          : timeout;

      const response = await fetchImpl(input, { ...init, signal });
      if (!retryable || !isRetryableStatus(response.status) || attempt === attempts - 1) return response;

      await response.body?.cancel();
      const wait = retryAfterMs(response.headers, now()) ?? backoffMs(attempt, baseDelayMs, maxDelayMs, random);
      await sleep(Math.min(wait, maxRetryAfterMs));
    } catch (err) {
      lastError = err;
      if (!retryable || attempt === attempts - 1) throw err;
      await sleep(backoffMs(attempt, baseDelayMs, maxDelayMs, random));
    }
  }

  throw lastError ?? new Error("Request failed");
}
