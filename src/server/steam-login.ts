/**
 * One-click "Sign in with Steam" for acevo.gg.
 *
 * acevo.gg keeps its session in an HttpOnly cookie, so no page script (and no bookmarklet)
 * can hand it over. Instead the server opens a sign-in window of its own: an installed
 * browser started with a brand-new, throwaway profile and a remote-control port bound to
 * 127.0.0.1. The player signs in on Steam's own page in that window -- the portal never
 * sees their Steam password -- and once acevo.gg shows them signed in, the server reads
 * the acevo.gg cookies of *that* window, checks them, keeps them, closes the window and
 * deletes its profile. The player's everyday browser profile and its cookies are never
 * touched.
 *
 * Two protocols, so it works with whatever is installed:
 *   - Chromium family (Edge, Chrome, Brave, Vivaldi, Opera): the DevTools protocol;
 *   - Firefox: WebDriver BiDi (Firefox no longer speaks the DevTools protocol).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { checkSession } from "./acevo.ts";
import { setCookies } from "./auth.ts";

const START_URL = "https://acevo.gg/daily-races";
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const POLL_MS = 1_000;

export interface SteamLoginState {
  state: "idle" | "opening" | "waiting" | "done" | "failed";
  message?: string;
  browser?: string;
  startedAt?: number;
}

let current: SteamLoginState = { state: "idle" };
let cancelCurrent: (() => void) | null = null;
const listeners: Array<(state: SteamLoginState) => void> = [];

export function steamLoginState(): SteamLoginState {
  return current;
}

export function onSteamLoginChange(listener: (state: SteamLoginState) => void): void {
  listeners.push(listener);
}

function setState(next: SteamLoginState) {
  current = next;
  for (const listener of listeners) listener(next);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------- finding a browser

type Family = "chromium" | "firefox";

interface BrowserInfo {
  path: string;
  name: string;
  family: Family;
}

function familyOf(path: string): Family | null {
  const exe = basename(path).toLowerCase();
  if (exe.startsWith("firefox")) return "firefox";
  if (
    /^(msedge|chrome|chromium|brave|vivaldi|opera|launcher)\.exe$|chrome$|chromium$|microsoft edge$|brave browser$/i.test(
      exe,
    )
  ) {
    return "chromium";
  }
  return null;
}

/** Browsers registered with Windows ("Default apps"), read with reg.exe. */
function registeredBrowsers(): string[] {
  if (process.platform !== "win32") return [];
  const paths: string[] = [];
  for (const hive of ["HKLM", "HKCU", "HKLM\\SOFTWARE\\WOW6432Node"]) {
    const key = hive.includes("SOFTWARE")
      ? `${hive}\\Clients\\StartMenuInternet`
      : `${hive}\\SOFTWARE\\Clients\\StartMenuInternet`;
    try {
      const out = Bun.spawnSync(["reg", "query", key, "/s"], {
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      }).stdout.toString();
      let inCommand = false;
      for (const line of out.split(/\r?\n/)) {
        if (/^HKEY_/.test(line)) inCommand = /\\shell\\open\\command$/i.test(line.trim());
        const m = inCommand && line.match(/\(Default\)\s+REG_(?:EXPAND_)?SZ\s+"?([^"]+?\.exe)"?/i);
        if (m) paths.push(m[1]);
      }
    } catch {
      // no such key
    }
  }
  return paths;
}

function findBrowsers(): BrowserInfo[] {
  const env = process.env;
  const pf = env.ProgramFiles || "C:\\Program Files";
  const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const local = env.LOCALAPPDATA || "";
  const known = [
    join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    join(local, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    join(local, "Vivaldi", "Application", "vivaldi.exe"),
    join(pf, "Mozilla Firefox", "firefox.exe"),
    join(pf86, "Mozilla Firefox", "firefox.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Firefox.app/Contents/MacOS/firefox",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/microsoft-edge",
    "/usr/bin/firefox",
  ];
  const seen = new Set<string>();
  const found: BrowserInfo[] = [];
  for (const path of [...known, ...registeredBrowsers()]) {
    const key = path.toLowerCase();
    if (seen.has(key) || !existsSync(path)) continue;
    seen.add(key);
    const family = familyOf(path);
    if (family) found.push({ path, family, name: basename(path).replace(/\.exe$/i, "") });
  }
  // Chromium first (the most tested path), then Firefox.
  return found.sort((a, b) => (a.family === b.family ? 0 : a.family === "chromium" ? -1 : 1));
}

async function freePort(): Promise<number> {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = server.port;
  server.stop(true);
  return port;
}

// ---------------------------------------------------------- protocol clients

interface PageState {
  host: string;
  ready: string;
  login: boolean;
}

/** What the sign-in loop needs from a browser, whatever protocol it speaks. */
interface Driver {
  page(): Promise<PageState | null>;
  clickLogin(): Promise<void>;
  cookieHeader(): Promise<string>;
  close(): Promise<void>;
  closed(): boolean;
}

const PAGE_PROBE =
  "JSON.stringify({ host: location.host, ready: document.readyState, login: !!document.querySelector('a[href=\"/users/auth/steam\"]') })";
const CLICK_LOGIN = "document.querySelector('a[href=\"/users/auth/steam\"]').click()";

/** JSON-RPC over a WebSocket: the shape both protocols share. */
function rpc(
  url: string,
): Promise<{ send: (method: string, params?: object) => Promise<any>; close: () => void; closed: () => boolean }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let nextId = 1;
    let isClosed = false;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    ws.onopen = () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((res, rej) => {
            if (isClosed) return rej(new Error("sign-in window closed"));
            const id = nextId++;
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        close: () => ws.close(),
        closed: () => isClosed,
      });
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      const p = typeof msg.id === "number" ? pending.get(msg.id) : undefined;
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error)
        p.reject(new Error(typeof msg.error === "string" ? `${msg.error}: ${msg.message || ""}` : msg.error.message));
      else p.resolve(msg.result);
    };
    ws.onerror = () => reject(new Error("could not talk to the sign-in window"));
    ws.onclose = () => {
      isClosed = true;
      for (const p of pending.values()) p.reject(new Error("sign-in window closed"));
      pending.clear();
    };
  });
}

async function chromiumDriver(port: number): Promise<Driver> {
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 75 && !target; i++) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
        type: string;
        url: string;
        webSocketDebuggerUrl: string;
      }>;
      target = list.find((t) => t.type === "page" && t.url.includes("acevo.gg"));
    } catch {
      // not listening yet
    }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error("The sign-in window did not load acevo.gg.");
  const cdp = await rpc(target.webSocketDebuggerUrl);
  return {
    page: () =>
      cdp
        .send("Runtime.evaluate", { expression: PAGE_PROBE, returnByValue: true })
        .then((r) => JSON.parse(r.result.value) as PageState)
        .catch(() => null),
    clickLogin: () => cdp.send("Runtime.evaluate", { expression: CLICK_LOGIN }).then(() => undefined),
    cookieHeader: async () => {
      const { cookies } = (await cdp.send("Network.getCookies", { urls: ["https://acevo.gg/"] })) as {
        cookies: Array<{ name: string; value: string }>;
      };
      return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    },
    close: async () => {
      await cdp.send("Browser.close").catch(() => undefined);
      cdp.close();
    },
    closed: () => cdp.closed(),
  };
}

async function firefoxDriver(port: number): Promise<Driver> {
  let bidi: Awaited<ReturnType<typeof rpc>> | null = null;
  for (let i = 0; i < 100 && !bidi; i++) {
    bidi = await rpc(`ws://127.0.0.1:${port}/session`).catch(() => null);
    if (!bidi) await sleep(200);
  }
  if (!bidi) throw new Error("The sign-in window did not start.");
  const session = bidi;
  await session.send("session.new", { capabilities: {} });

  const context = async (): Promise<string | null> => {
    const tree = (await session.send("browsingContext.getTree", {})) as { contexts: Array<{ context: string }> };
    return tree.contexts[0]?.context ?? null;
  };
  const evaluate = async (expression: string) => {
    const ctx = await context();
    if (!ctx) throw new Error("no page");
    return session.send("script.evaluate", { expression, target: { context: ctx }, awaitPromise: false });
  };

  return {
    page: () =>
      evaluate(PAGE_PROBE)
        .then((r) => (r.type === "success" ? (JSON.parse(r.result.value) as PageState) : null))
        .catch(() => null),
    clickLogin: () => evaluate(CLICK_LOGIN).then(() => undefined),
    cookieHeader: async () => {
      const { cookies } = (await session.send("storage.getCookies", { filter: { domain: "acevo.gg" } })) as {
        cookies: Array<{ name: string; value: { type: string; value: string } }>;
      };
      return cookies.map((c) => `${c.name}=${c.value.value}`).join("; ");
    },
    close: async () => {
      await session.send("browser.close", {}).catch(() => undefined);
      session.close();
    },
    closed: () => session.closed(),
  };
}

// Firefox shows welcome pages and nags in a fresh profile; a sign-in window needs none.
const FIREFOX_PREFS = [
  'user_pref("browser.aboutwelcome.enabled", false);',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");',
  'user_pref("startup.homepage_welcome_url", "");',
  'user_pref("startup.homepage_welcome_url.additional", "");',
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);',
  'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
  'user_pref("browser.tabs.warnOnClose", false);',
  'user_pref("app.update.disabledForTesting", true);',
].join("\n");

function launchArgs(browser: BrowserInfo, profile: string, port: number): string[] {
  if (browser.family === "firefox") {
    writeFileSync(join(profile, "user.js"), FIREFOX_PREFS);
    return [
      browser.path,
      "--profile",
      profile,
      "--no-remote",
      "--new-instance",
      "--remote-debugging-port",
      String(port),
      START_URL,
    ];
  }
  return [
    browser.path,
    `--user-data-dir=${profile}`,
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-fre",
    "--disable-sync",
    "--disable-extensions",
    "--window-size=1100,860",
    `--app=${START_URL}`,
  ];
}

// ------------------------------------------------------------------ sign-in

/**
 * Open the sign-in window and wait for the player in the background. Resolves at once with
 * whether the window could be opened; progress is reported through steamLoginState().
 */
export async function startSteamLogin(): Promise<{ ok: boolean; error?: string }> {
  if (current.state === "opening" || current.state === "waiting") {
    return { ok: true }; // already open: the player may just have lost the window
  }
  const browser = findBrowsers()[0];
  if (!browser) {
    setState({
      state: "failed",
      message:
        "No supported browser found (Edge, Chrome, Brave, Vivaldi, Opera or Firefox). Use the other way to sign in.",
    });
    return { ok: false, error: current.message };
  }

  setState({ state: "opening", browser: browser.name, startedAt: Date.now() });
  let profile = "";
  let port = 0;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    profile = mkdtempSync(join(tmpdir(), "ace-daily-portal-signin-"));
    port = await freePort();
    proc = Bun.spawn(launchArgs(browser, profile, port), { stdout: "ignore", stderr: "ignore" });
  } catch (err) {
    // Without this the state would stay "opening" and every later attempt would be ignored.
    if (profile) rmSync(profile, { recursive: true, force: true });
    const error = `Could not open ${browser.name}: ${err instanceof Error ? err.message : String(err)}`;
    setState({ state: "failed", browser: browser.name, message: error });
    return { ok: false, error };
  }

  let cancelled = false;
  cancelCurrent = () => {
    cancelled = true;
  };

  const cleanUp = async (driver: Driver | null) => {
    if (driver && !driver.closed()) await driver.close();
    try {
      proc.kill();
    } catch {
      // already gone
    }
    await Promise.race([proc.exited, sleep(5000)]).catch(() => undefined);
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        if (!existsSync(profile)) break;
      } catch {
        // the browser releases its files a moment after exiting
      }
      await sleep(500);
    }
  };

  void (async () => {
    let driver: Driver | null = null;
    let failure = "";
    try {
      driver = browser.family === "firefox" ? await firefoxDriver(port) : await chromiumDriver(port);
      setState({
        state: "waiting",
        browser: browser.name,
        startedAt: current.startedAt,
        message: "Sign in with Steam in the window that opened.",
      });

      const deadline = Date.now() + LOGIN_TIMEOUT_MS;
      let clickedLogin = false;
      let lastChecked = "";
      let lastHost = "";

      while (!cancelled && !driver.closed()) {
        if (Date.now() > deadline) throw new Error("Sign-in timed out. Try again.");
        await sleep(POLL_MS);

        const page = await driver.page();
        if (process.env.DP_SIGNIN_DEBUG && page && page.host !== lastHost) {
          console.log(`[sign-in] page: ${page.host} (login button: ${page.login})`);
        }
        lastHost = page?.host ?? lastHost;
        if (!page || page.ready !== "complete" || page.host !== "acevo.gg") continue;

        if (page.login) {
          // Signed out on acevo.gg: go straight to Steam, once. (acevo.gg's Login is a
          // POST button, so it is clicked rather than navigated to.)
          if (!clickedLogin) {
            clickedLogin = true;
            await driver.clickLogin().catch(() => undefined);
          }
          continue;
        }

        // Signed in on acevo.gg: take this window's acevo.gg cookies and verify them.
        const header = await driver.cookieHeader().catch(() => "");
        if (!header || header === lastChecked) continue;
        lastChecked = header;

        const check = await checkSession(header);
        if (check.signedIn) {
          setCookies(header);
          setState({ state: "done", browser: browser.name, message: "Signed in to acevo.gg." });
          return;
        }
      }
      if (!cancelled) failure = "The sign-in window was closed before signing in.";
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      await cleanUp(driver);
      cancelCurrent = null;
    }
    if (failure) setState({ state: "failed", browser: browser.name, message: failure });
    else if (cancelled) setState({ state: "idle" });
  })();

  return { ok: true };
}

export function cancelSteamLogin(): void {
  cancelCurrent?.();
}

/** For diagnostics: which browsers the sign-in window could use, best first. */
export function signInBrowsers(): BrowserInfo[] {
  return findBrowsers();
}
