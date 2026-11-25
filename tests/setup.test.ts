import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WEB_FILES } from "../src/server/assets.ts";
import { fromOwnPage, handleSetup, type SetupContext } from "../src/server/setup.ts";

const ORIGIN = "http://127.0.0.1:41920";
const ORIGINS = new Set([ORIGIN, "http://localhost:41920"]);

function request(method: string, headers: Record<string, string>): Request {
  return new Request(`${ORIGIN}/api/setup`, { method, headers });
}

describe("fromOwnPage", () => {
  const own = (method: string, headers: Record<string, string>) =>
    fromOwnPage(request(method, headers), ORIGINS, 41920);

  test("accepts the page itself", () => {
    expect(own("GET", { host: "127.0.0.1:41920" })).toBe(true);
    expect(own("POST", { host: "localhost:41920", origin: "http://localhost:41920" })).toBe(true);
  });

  test("refuses other websites, DNS rebinding, the bridge and local programs", () => {
    expect(own("GET", { host: "evil.example:41920" })).toBe(false);
    expect(own("GET", { host: "127.0.0.1:41920", origin: "https://evil.example" })).toBe(false);
    expect(own("POST", { host: "127.0.0.1:41920", origin: "https://evil.example" })).toBe(false);
    expect(own("POST", { host: "127.0.0.1:41920", origin: "null" })).toBe(false);
    expect(own("POST", { host: "127.0.0.1:41920" })).toBe(false); // the CLI, MCP, curl
    expect(own("GET", {})).toBe(false); // the in-game file bridge has no Host
  });
});

describe("handleSetup", () => {
  let quits = 0;
  const context = (body: Record<string, unknown> = {}): SetupContext => ({
    origins: ORIGINS,
    body,
    appInstalled: () => undefined,
    quit: () => {
      quits += 1;
    },
  });
  const call = (path: string, method: string, headers: Record<string, string>, body = {}) =>
    handleSetup(path, method, new Request(ORIGIN + path, { method, headers }), context(body));
  const page = { host: "127.0.0.1:41920", origin: ORIGIN };

  test("does nothing for anyone but the page", async () => {
    for (const path of ["quit", "steam", "startup", "loader", "app", "settings"]) {
      const result = await call(
        `/api/setup/${path}`,
        "POST",
        { host: "127.0.0.1:41920" },
        { action: "add", enabled: true },
      );
      expect(result?.status).toBe(403);
    }
    expect(quits).toBe(0);
  });

  test("ignores unknown routes and incomplete bodies", async () => {
    expect(await call("/api/setup/nope", "POST", page)).toBeNull();
    expect((await call("/api/setup/startup", "POST", page))?.status).toBe(400);
    expect((await call("/api/setup/steam", "POST", page, { action: "format" }))?.status).toBe(400);
    expect((await call("/api/setup/quit", "POST", page))?.body.success).toBe(true);
    expect(quits).toBe(1);
  });
});

describe("setup page", () => {
  const html = readFileSync(join(import.meta.dir, "..", "src", "ui", "app", "setup.html"), "utf-8");

  test("is served with the icon", () => {
    expect(WEB_FILES["/setup.html"]).toBeDefined();
    expect(WEB_FILES["/favicon.ico"]).toBeDefined();
  });

  test("never builds markup from data, and calls only existing routes", () => {
    expect(html).not.toContain("innerHTML"); // launch options and account names are shown as text
    const source = readFileSync(join(import.meta.dir, "..", "src", "server", "setup.ts"), "utf-8");
    const routes = new Set([...html.matchAll(/"(\/api\/setup[a-z/]*)"/g)].map((match) => match[1]));
    expect(routes.size).toBeGreaterThan(5);
    for (const route of routes) expect(source).toContain(`"${route}"`);
  });
});
