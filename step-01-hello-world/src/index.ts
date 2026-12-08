import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Create the stateless mcp handler once at module level.
// Per request, it invokes the factory function to build a fresh McpServer
// with tools registered, ensuring zero request state leaks across requests.
const handler = createMcpHandler(
  () => {
    const server = new McpServer({
      name: "learn-mcp-step-01",
      version: "1.0.0",
    });

    // 1. greet tool
    server.registerTool(
      "greet",
      {
        description: "Greet a person warmly by name",
        inputSchema: z.object({
          name: z.string().describe("The name of the person to greet"),
        }),
      },
      async ({ name }) => {
        return {
          content: [
            {
              type: "text",
              text: `Hello, ${name}! Welcome to Stockroom's remote MCP server.`,
            },
          ],
        };
      }
    );

    // 2. get_time tool
    server.registerTool(
      "get_time",
      {
        description: "Get the current ISO timestamp, optionally adjusted or described for an IANA timezone",
        inputSchema: z.object({
          timezone: z
            .string()
            .optional()
            .describe("Optional IANA timezone (e.g. America/New_York, Asia/Karachi), defaults to UTC"),
        }),
      },
      async ({ timezone }) => {
        const now = new Date();
        let timeString = now.toISOString();
        if (timezone) {
          try {
            timeString = new Intl.DateTimeFormat("en-US", {
              timeZone: timezone,
              dateStyle: "full",
              timeStyle: "long",
            }).format(now);
          } catch {
            timeString = `${now.toISOString()} (Invalid timezone '${timezone}', defaulted to UTC format)`;
          }
        }
        return {
          content: [
            {
              type: "text",
              text: `Current time (${timezone || "UTC"}): ${timeString}`,
            },
          ],
        };
      }
    );

    return server;
  },
);


export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return handler.fetch(request, env);
    }
    // Return 404 for any other path, including /.well-known/oauth-*,
    // so MCP clients recognize that no OAuth sign-in is required.
    return new Response("Not Found", { status: 404 });
  },
};
