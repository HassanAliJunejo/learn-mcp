# NOTES.md — Step 01: Hello World

Live MCP URL: `https://learn-mcp-step-01.hassan-junejo.workers.dev/mcp`

## Architecture Choices
- **Stateless Handler (`createMcpHandler`)**: Built with Cloudflare Workers and MCP SDK v2 (`@modelcontextprotocol/server`), adhering strictly to the 2026-07-28 specification (no session state or initialize handshake).
- **Per-Request Server Factory**: The `McpServer` instance and tool registrations are instantiated inside a factory function called per request. This prevents any request state contamination in module scope.
- **Tools Registered**:
  1. `greet`: takes `name` (string) and returns a personalized greeting from Stockroom.
  2. `get_time`: takes optional `timezone` (string) and returns the formatted date/time.
- **404 for Non-MCP Paths**: Any request path other than `/mcp` (including `/.well-known/oauth-*`) returns a clean `404 Not Found`, so MCP clients like Claude immediately recognize the server requires no OAuth sign-in.

## Deployment & Verification
- Deployed to Cloudflare Workers at `https://learn-mcp-step-01.hassan-junejo.workers.dev/mcp`.
- Verified locally with MCP Inspector against `wrangler dev` (localhost:8787/mcp) — tools listed and called successfully.
- Verified end-to-end in Claude (claude.ai / Claude Desktop) — `greet` and `get_time` called successfully.
- Verified end-to-end in ChatGPT (custom MCP server) — `greet` and `get_time` called successfully.

## Test Results
- **Typecheck (`npm run typecheck`)**: Passed successfully with `wrangler types && tsc --noEmit` (zero errors).
- **Vitest Concurrency Test (`npm test`)**: 3/3 tests passed:
  1. `returns 404 for non-mcp paths`: ✅ PASSED
  2. `handles 20 concurrent requests with distinct inputs to prove complete statelessness`: ✅ PASSED — 20 concurrent requests with distinct names (`User-1` to `User-20`) were sent to `/mcp`. Each returned its correct personalized greeting without interference or leakage, confirming absolute statelessness.
  3. `handles get_time tool correctly alongside greet`: ✅ PASSED — concurrent `get_time` call returned correct formatted time.
- **Deploy (`npx wrangler deploy`)**: ✅ Deployed successfully to Cloudflare Workers.

## Practice Questions Answers
Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C

## Reflection
- **What I learned:** How to build and deploy a stateless remote MCP server over Streamable HTTP using Cloudflare Workers, `createMcpHandler`, and Zod validation schemas. Also learned the importance of returning 404 for OAuth well-known endpoints to signal no auth is required.
- **What was hard and how I got past it:** Ensuring the test runner handled Cloudflare Workers bindings and JSON-RPC / SSE framing correctly in Vitest, which was resolved by constructing valid JSON-RPC POST payloads with proper `Host` headers and parsing responses robustly.
- **What I will learn next on my own:** How to design advanced MCP tools with rich schemas and resources in Step 02.
