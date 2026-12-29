import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";
import { protectText, unprotectText } from "./secret.ts";
import type { AuthSession } from "./types.ts";

const SESSION_PATH = join(dataDir(), "session.json");

/** session.json: on Windows the cookies are encrypted for this account (see secret.ts). */
interface StoredSession extends AuthSession {
  protectedCookies?: string;
}

/** The last decrypted value: the session is read on every request. */
let decrypted: { from: string; cookies: string } | null = null;

/** A session Windows would not encrypt: its cookies are never written, so it lasts until we exit. */
let unsaved: { path: string; session: AuthSession } | null = null;

export function loadSession(path = SESSION_PATH): AuthSession {
  if (unsaved?.path === path) return unsaved.session;
  if (!existsSync(path)) {
    return { authenticated: false };
  }
  try {
    const { protectedCookies, ...session } = JSON.parse(readFileSync(path, "utf-8")) as StoredSession;
    if (!protectedCookies) {
      // Saved by an earlier version: encrypt it now, without asking for a new sign-in.
      if (session.cookies && process.platform === "win32") upgradeSession(session, path);
      return session;
    }
    if (decrypted?.from !== protectedCookies) {
      const cookies = unprotectText(protectedCookies);
      // A file copied from another PC or account: only a new sign-in helps.
      if (!cookies) return { authenticated: false, expired: true };
      decrypted = { from: protectedCookies, cookies };
    }
    return { ...session, cookies: decrypted.cookies };
  } catch {
    return { authenticated: false };
  }
}

function upgradeSession(session: AuthSession, path: string): void {
  try {
    writeSession(session, path);
  } catch {
    // read-only or in use: it still works as it is, and the next read tries again
  }
}

function writeSession(session: AuthSession, path: string, encrypt = protectText): void {
  const { cookies, ...rest } = session;
  const protectedCookies = cookies ? encrypt(cookies) : null;
  const refused = Boolean(cookies) && !protectedCookies && process.platform === "win32";
  let stored: StoredSession = protectedCookies ? { ...rest, protectedCookies } : session;
  if (refused) {
    console.error("[auth] Windows could not encrypt the session: it is kept in memory until the companion closes");
    stored = { ...rest, authenticated: false, expired: true };
  }
  // Atomic write, and 0600 where the platform honours modes: the file holds live cookies.
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(stored, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
  unsaved = refused ? { path, session } : null;
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows has no POSIX mode; the encryption and the per-user profile protect it there.
  }
}

export function saveSession(session: AuthSession, path = SESSION_PATH, encrypt = protectText): void {
  writeSession(session, path, encrypt);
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
