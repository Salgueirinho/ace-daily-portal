/**
 * Every file the companion serves or installs, imported as files so `bun build --compile`
 * embeds them in DailyPortal.exe. From a source checkout these resolve to the files on
 * disk; in the exe, to the embedded copies. Read them with Bun.file(path).
 */
// @ts-ignore -- a file import: Bun returns its path
import uiIcon from "../ui/app/icon.ico" with { type: "file" };
import uiIndex from "../ui/app/index.html" with { type: "file" };
import uiLogin from "../ui/app/login.html" with { type: "file" };
// @ts-ignore -- a file import: Bun returns its path
import uiPortalCss from "../ui/app/portal.css" with { type: "file" };
// @ts-ignore -- a file import: Bun returns its path
import uiPortalJs from "../ui/app/portal.js" with { type: "file" };
import uiSetup from "../ui/app/setup.html" with { type: "file" };
import appJson from "../ui/ingame/app.json" with { type: "file" };
// @ts-ignore -- a file import: Bun returns its path
import appCss from "../ui/ingame/dailyportal.css" with { type: "file" };
// @ts-ignore -- a file import: Bun returns its path
import appJs from "../ui/ingame/dailyportal.js" with { type: "file" };
import appPreview from "../ui/ingame/preview.html" with { type: "file" };

/** `with { type: "file" }` yields a path string at runtime; TypeScript does not model it. */
const path = (file: unknown) => file as string;

/** Served by the companion: URL path -> file. */
export const WEB_FILES: Record<string, string> = {
  "/index.html": path(uiIndex),
  "/login.html": path(uiLogin),
  "/setup.html": path(uiSetup),
  "/favicon.ico": path(uiIcon),
  "/portal.js": path(uiPortalJs),
  "/portal.css": path(uiPortalCss),
  "/ingame/preview.html": path(appPreview),
  "/ingame/dailyportal.js": path(appJs),
  "/ingame/dailyportal.css": path(appCss),
  "/ingame/app.json": path(appJson),
};

/** The tray icon: the .ico on disk in a checkout, the embedded copy in the exe. */
export const ICON_FILE = path(uiIcon);

/** The in-game app, as installed into Saved Games\ACE\mods\uiresources\ACEUIAppLoader\dailyportal. */
export const APP_FILES: Record<string, string> = {
  "app.json": path(appJson),
  "portal.js": path(uiPortalJs),
  "portal.css": path(uiPortalCss),
  "dailyportal.js": path(appJs),
  "dailyportal.css": path(appCss),
};
