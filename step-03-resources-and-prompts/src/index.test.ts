import { describe, it, expect } from "vitest";
import worker from "./index";

describe("Step 03 MCP Server - Tools, Resources, and Prompts", () => {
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
    const kv = { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => ({ keys: [] }) } as unknown as KVNamespace;
    const res = await worker.fetch(req, { NOTES: kv } as never, {} as ExecutionContext);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("create_note");
    expect(text).toContain("delete_note");
  });

  it("lists resources and reads a note resource via resources/list and resources/read", async () => {
    const sampleNote = { id: "n_test1", title: "Test Note", body: "Hello resources", tags: ["demo"], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const kv = {
      get: async (key: string) => {
        if (key === "notes:index") return JSON.stringify(["n_test1"]);
        if (key === "note:n_test1") return JSON.stringify(sampleNote);
        return null;
      },
      put: async () => {},
      delete: async () => {},
    } as unknown as KVNamespace;

    // 1. List resources
    const listReq = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Host": "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "list-res", method: "resources/list", params: {} }),
    });
    const listRes = await worker.fetch(listReq, { NOTES: kv } as never, {} as ExecutionContext);
    const listText = await listRes.text();
    expect(listRes.status).toBe(200);
    expect(listText).toContain("resources");

    // 2. Read resource
    const readReq = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Host": "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "read-res", method: "resources/read", params: { uri: "note://n_test1" } }),
    });
    const readRes = await worker.fetch(readReq, { NOTES: kv } as never, {} as ExecutionContext);
    const readText = await readRes.text();
    expect(readRes.status).toBe(200);
    expect(readText).toContain("Hello");
  });

  it("lists and gets prompt summarize_notes via prompts/list and prompts/get", async () => {
    const listReq = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Host": "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "list-prompts", method: "prompts/list", params: {} }),
    });
    const kv = { get: async () => null } as unknown as KVNamespace;
    const listRes = await worker.fetch(listReq, { NOTES: kv } as never, {} as ExecutionContext);
    const listText = await listRes.text();
    expect(listRes.status).toBe(200);
    expect(listText).toContain("summarize_notes");

    // Get prompt
    const getReq = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Host": "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "get-prompt", method: "prompts/get", params: { name: "summarize_notes", arguments: { tag: "demo" } } }),
    });
    const getRes = await worker.fetch(getReq, { NOTES: kv } as never, {} as ExecutionContext);
    const getText = await getRes.text();
    expect(getRes.status).toBe(200);
    expect(getText).toContain("summarize");
  });
});
