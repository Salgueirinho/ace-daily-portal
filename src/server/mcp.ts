import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import pkg from "../../package.json";
import { getAuthStatus } from "./auth.ts";
import { listDailyRaces, getDailyRace, getRegistrationForm, registerForRace, withdrawFromRace } from "./api.ts";
import * as aceDiscovery from "./discovery.ts";

// Safety switch: agents cannot mutate race registration unless explicitly enabled.
const ALLOW_AGENT_MUTATIONS = process.env.ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS === "true";

/** A fresh MCP server per client session; McpServer binds to one transport at a time. */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "ace-daily-portal",
      version: pkg.version,
    },
    {
      instructions:
        "Companion server for the ACE Daily Portal mod. Provides read access to daily races, " +
        "auth status, and AC EVO path discovery. Write operations (register/withdraw) require " +
        "ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS=true to be set in the environment.",
    }
  );

  // --- Resources ---

  server.registerResource(
    "upcoming-daily-races",
    "daily-races://upcoming",
    {
      mimeType: "application/json",
      description: "List of upcoming acevo.gg daily races with registration status.",
    },
    async () => {
      const result = await listDailyRaces();
      return {
        contents: [
          {
            uri: "daily-races://upcoming",
            mimeType: "application/json",
            text: JSON.stringify(result.data, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "auth-status",
    "auth://status",
    {
      mimeType: "application/json",
      description: "Current authentication status with acevo.gg / SimGrid.",
    },
    async () => {
      const session = getAuthStatus();
      return {
        contents: [
          {
            uri: "auth://status",
            mimeType: "application/json",
            text: JSON.stringify(session, null, 2),
          },
        ],
      };
    }
  );

  // --- Tools ---

  server.registerTool(
    "list_daily_races",
    {
      description: "List all upcoming acevo.gg daily races with driver counts (public data; registration state when signed in).",
    },
    async () => {
      const result = await listDailyRaces();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_daily_race",
    {
      description: "Get details for a specific daily race by ID.",
      inputSchema: {
        id: z.string().describe("The race ID"),
      },
    },
    async ({ id }: { id: string }) => {
      const result = await getDailyRace(id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_registration_form",
    {
      description: "List the cars acevo.gg offers for a race and the currently selected one (needs a sign-in).",
      inputSchema: {
        id: z.string().describe("The race ID"),
      },
    },
    async ({ id }: { id: string }) => {
      const result = await getRegistrationForm(id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "register_for_race",
    {
      description: "Register for a daily race. Requires explicit user confirmation or env var.",
      inputSchema: {
        id: z.string().describe("The race ID"),
        confirm: z.boolean().optional().describe("Must be true to allow agent mutation"),
        carId: z.string().optional().describe("Optional car ID to register with"),
      },
    },
    async ({ id, confirm, carId }: { id: string; confirm?: boolean; carId?: string }) => {
      if (!ALLOW_AGENT_MUTATIONS || confirm !== true) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  error:
                    "Agent mutations are disabled by default. Set ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS=true and pass confirm=true to register.",
                },
                null,
                2
              ),
            },
          ],
        };
      }
      const result = await registerForRace(id, carId);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "withdraw_from_race",
    {
      description: "Withdraw from a daily race. Requires explicit user confirmation or env var.",
      inputSchema: {
        id: z.string().describe("The race ID"),
        confirm: z.boolean().optional().describe("Must be true to allow agent mutation"),
      },
    },
    async ({ id, confirm }: { id: string; confirm?: boolean }) => {
      if (!ALLOW_AGENT_MUTATIONS || confirm !== true) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  error:
                    "Agent mutations are disabled by default. Set ACE_DAILY_PORTAL_ALLOW_AGENT_MUTATIONS=true and pass confirm=true to withdraw.",
                },
                null,
                2
              ),
            },
          ],
        };
      }
      const result = await withdrawFromRace(id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "check_auth_status",
    {
      description: "Check whether the user is authenticated with acevo.gg / SimGrid.",
    },
    async () => {
      const session = getAuthStatus();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(session, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "discover_ace_paths",
    {
      description: "Search this PC for Assetto Corsa EVO installation and save directories.",
    },
    async () => {
      const result = aceDiscovery.discoverAll();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "build_app_loader_package",
    {
      description:
        "Build the ACE UI App Loader app into dist/ACEUIAppLoader/ (laid out as Saved Games\\ACE: the app folder plus its empty Video marker).",
    },
    async () => {
      try {
        const { buildAppLoaderPackage } = await import("../scripts/build-app-loader.ts");
        const result = buildAppLoaderPackage();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ success: true, ...result }, null, 2),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ success: false, error: message }, null, 2),
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "build_kspkg",
    {
      description: "Build the DailyPortal.kspkg override from the local content.kspkg (requires AC EVO installed).",
    },
    async () => {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: false,
                error:
                  "build_kspkg is not yet available via MCP. Run 'bun run build:kspkg' manually once content.kspkg is present.",
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  return server;
}

interface McpSession {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
}

const sessions = new Map<string, McpSession>();

/**
 * One McpServer + transport per client session. A single shared transport means the
 * second MCP client (another editor, an agent and a CLI) collides with the first.
 */
export async function handleMcpRequest(request: Request): Promise<Response> {
  const sessionId = request.headers.get("mcp-session-id");
  if (sessionId) {
    const existing = sessions.get(sessionId);
    if (existing) return existing.transport.handleRequest(request);
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Unknown MCP session" }, id: null }),
      { status: 404, headers: { "Content-Type": "application/json" } }
    );
  }

  let session: McpSession | undefined;
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: false,
    onsessioninitialized: (id) => {
      if (session) sessions.set(id, session);
    },
    onsessionclosed: (id) => {
      sessions.delete(id);
    },
  });

  const server = createMcpServer();
  session = { server, transport };
  transport.onclose = () => {
    const id = transport.sessionId;
    if (id) sessions.delete(id);
  };

  await server.connect(transport);
  return transport.handleRequest(request);
}
