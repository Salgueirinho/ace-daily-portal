import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { AuthSession } from "./types.ts";
import { dataDir } from "./paths.ts";

const SESSION_PATH = join(dataDir(), "session.json");

export function loadSession(): AuthSession {
  if (!existsSync(SESSION_PATH)) {
    return { authenticated: false };
  }
  try {
    return JSON.parse(readFileSync(SESSION_PATH, "utf-8")) as AuthSession;
  } catch {
    return { authenticated: false };
  }
}

export function saveSession(session: AuthSession): void {
  writeFileSync(SESSION_PATH, JSON.stringify(session, null, 2));
  for (const listener of sessionListeners) listener();
}

const sessionListeners: Array<() => void> = [];

/** Called whenever the session changes (sign-in, sign-out, expiry). */
export function onSessionChange(listener: () => void): void {
  sessionListeners.push(listener);
}

export function getAuthStatus(): Omit<AuthSession, "cookies"> {
  const session = loadSession();
  if (session.expiresAt && new Date(session.expiresAt) < new Date()) {
    return { authenticated: false, expired: true };
  }
  const { cookies: _, ...rest } = session;
  return rest;
}

/**
 * Pull the acevo.gg cookies out of whatever the player pasted: the bare cookie string,
 * a "Cookie: ..." header line, or a whole "Copy as cURL" command (bash or cmd).
 */
export function parseCookieInput(input: string): string {
  const text = input.trim();
  const curl =
    text.match(/-H\s+\^?["']\^?cookie:\s*([^"']+?)\^?["']/i) ||
    text.match(/(?:-b|--cookie)\s+\^?["']([^"']+?)\^?["']/i);
  if (curl) return curl[1].replace(/\^/g, "").trim();
  const header = text.match(/^cookie:\s*(.+)$/im);
  if (header) return header[1].trim();
  return text.replace(/^["']|["']$/g, "").trim();
}

export function setCookies(cookieString: string, username?: string): AuthSession {
  const session: AuthSession = {
    authenticated: true,
    username,
    cookies: parseCookieInput(cookieString),
    verifiedAt: new Date().toISOString(),
  };
  saveSession(session);
  return session;
}

/** acevo.gg rejected the stored cookies: keep nothing that pretends to be signed in. */
export function markSessionExpired(): void {
  const session = loadSession();
  if (!session.authenticated) return;
  saveSession({ authenticated: false, expired: true, username: session.username });
}

export function clearSession(): void {
  saveSession({ authenticated: false });
}

/**
 * In a real implementation this would:
 * 1. Generate a Steam OpenID redirect URL
 * 2. Open the user's system browser or a local WebView
 * 3. Capture the callback and exchange it for a SimGrid session
 *
 * For now we return instructions and expect the user to paste cookies from their browser.
 */
export function initiateLogin(): { url: string; message: string } {
  return {
    url: "https://acevo.gg/users/auth/steam",
    message:
      "Open https://acevo.gg/users/auth/steam in your browser, log in via Steam, then POST your session cookies to /auth/cookies as a raw Cookie header string.",
  };
}
