/**
 * Open a URL in the default browser. Only ever called with our own addresses.
 * `ACE_DAILY_PORTAL_OPEN_BROWSER=off` keeps tests and headless runs from opening tabs.
 */
export function openUrl(url: string): boolean {
  if (process.env.ACE_DAILY_PORTAL_OPEN_BROWSER === "off") return false;
  try {
    const cmd =
      process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : process.platform === "darwin"
          ? ["open", url]
          : ["xdg-open", url];
    Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
