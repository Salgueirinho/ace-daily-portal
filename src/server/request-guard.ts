/**
 * Who may talk to the local server. Any website open in the player's browser can send requests
 * to 127.0.0.1, so being local proves nothing.
 */
import { PORT } from "./config.ts";

/** A pasted cURL command or a race registration body is a few KB; nothing legitimate is near this. */
export const MAX_BODY_BYTES = 64 * 1024;

/** The pages served by the companion itself. */
export function allowedOrigins(port = PORT): string[] {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
}

/**
 * A page can point its own domain name at 127.0.0.1 (DNS rebinding) and then read our answers as
 * if they were its own. Its requests still carry that name in Host, so only ours are answered.
 */
export function hostAllowed(host: string | null, port = PORT): boolean {
  return host === `127.0.0.1:${port}` || host?.toLowerCase() === `localhost:${port}`;
}

/**
 * Whether a request comes from one of our own pages or from outside a browser (the bridge, a
 * script). A browser tells us where a request was made: Origin names the page, Sec-Fetch-Site
 * says whether it is the same site as the one being called. Foreign pages are refused even for
 * reads, so private answers (the signed-in player's results) never reach them.
 */
export function sameSite(headers: Headers, port = PORT): boolean {
  const origin = headers.get("origin");
  if (origin && !allowedOrigins(port).includes(origin)) return false;
  const site = headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

/** A request body as text, or null when it is larger than `limit` bytes. */
export async function readLimitedBody(request: Request, limit = MAX_BODY_BYTES): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  const text = await request.text();
  return Buffer.byteLength(text, "utf-8") > limit ? null : text;
}

/** No other site may show our pages in a frame and trick the player into clicking on them. */
export function protect(response: Response): Response {
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
