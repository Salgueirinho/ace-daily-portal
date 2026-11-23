import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleMcpRequest } from "../src/server/mcp.ts";

// Two independent clients against the real handler: the old implementation shared one
// transport, so the second initialize collided with the first.
describe("MCP sessions", () => {
  test("two clients connect and list tools at the same time", async () => {
    const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handleMcpRequest });
    const url = new URL(`http://127.0.0.1:${http.port}/mcp`);

    const makeClient = () =>
      new Client({ name: "mcp-test", version: "0.0.0" }, { capabilities: {} });

    const first = makeClient();
    const second = makeClient();

    try {
      await Promise.all([
        first.connect(new StreamableHTTPClientTransport(url)),
        second.connect(new StreamableHTTPClientTransport(url)),
      ]);

      const [firstTools, secondTools] = await Promise.all([first.listTools(), second.listTools()]);
      const names = firstTools.tools.map((tool) => tool.name);

      expect(names).toContain("list_daily_races");
      expect(names).toContain("get_registration_form");
      expect(names).toContain("list_my_results");
      expect(names).toContain("get_race_classification");
      expect(names).toContain("get_series_standings");
      expect(names).toContain("register_for_race");
      expect(secondTools.tools.map((tool) => tool.name)).toEqual(names);

      const resourceUris = (await first.listResources()).resources.map((resource) => resource.uri);
      expect(resourceUris).toContain("daily-races://upcoming");
    } finally {
      await Promise.allSettled([first.close(), second.close()]);
      http.stop(true);
    }
  });
});
