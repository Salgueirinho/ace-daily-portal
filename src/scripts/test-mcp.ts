import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SELF } from "../server/config.ts";

const MCP_URL = `${SELF}/mcp`;

async function main() {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  const client = new Client(
    { name: "ace-daily-portal-test-client", version: "0.1.0" },
    { capabilities: {} }
  );

  await client.connect(transport);
  console.log("✓ Connected to MCP server");

  const tools = await client.listTools();
  console.log(`✓ Listed ${tools.tools.length} tools:`);
  for (const tool of tools.tools) {
    console.log(`    - ${tool.name}`);
  }

  const resources = await client.listResources();
  console.log(`✓ Listed ${resources.resources.length} resources`);

  const result = await client.callTool({
    name: "list_daily_races",
    arguments: {},
  });
  console.log("✓ list_daily_races returned:");
  const contentText = (result.content as Array<{ text?: string }> | undefined)?.[0]?.text;
  console.log(contentText?.slice(0, 200) + "...");

  // Take a real race id from the list.
  const listed = contentText ? JSON.parse(contentText) : {};
  const races: Array<{ id: string; status: string }> = listed.data || listed.races || (Array.isArray(listed) ? listed : []);
  const raceId = (races.find((r) => r.status === "open") || races[0])?.id || "unknown";

  // Register should be blocked by default (agent safety).
  const registerResult = await client.callTool({
    name: "register_for_race",
    arguments: { id: raceId, confirm: true },
  });
  const registerText = (registerResult.content as Array<{ text?: string }> | undefined)?.[0]?.text;
  const registerJson = registerText ? JSON.parse(registerText) : {};
  if (registerJson.success === false && registerJson.error?.includes("Agent mutations are disabled")) {
    console.log("✓ register_for_race correctly blocked (agent mutations disabled)");
  } else if (registerJson.success === true) {
    console.log("✓ register_for_race succeeded (agent mutations enabled)");
  } else {
    console.log("? register_for_race returned:", registerText?.slice(0, 200));
  }

  await client.close();
  console.log("✓ Disconnected");
}

main().catch((err) => {
  console.error("MCP test failed:", err);
  process.exit(1);
});
