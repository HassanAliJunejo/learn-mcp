import { describe, it, expect } from "vitest";
import worker from "./index";

describe("Step 02 MCP Server - Notes tools", () => {
  it("returns 404 for non-mcp paths", async () => {
    const req = new Request("http://localhost/not-mcp");
    const res = await worker.fetch(req, { NOTES: undefined as never } as never, {} as ExecutionContext);
    expect(res.status).toBe(404);
  });

  it("exposes the four notes tools via tools/list", async () => {
    const payload = { jsonrpc: "2.0", id: "list-tools", method: "tools/list", params: {} };
    const req = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Host": "localhost" },
      body: JSON.stringify(payload),
    });
    // Provide a minimal KV stand-in so the handler can boot; tools/list does not touch KV.
    const kv = { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => ({ keys: [] }) } as unknown as KVNamespace;
    const res = await worker.fetch(req, { NOTES: kv } as never, {} as ExecutionContext);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("create_note");
    expect(text).toContain("delete_note");
  });
});