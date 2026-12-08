import { describe, it, expect } from "vitest";
import worker from "./index";

describe("Step 01 MCP Server - Stateless & Concurrent Tests", () => {
  it("returns 404 for non-mcp paths", async () => {
    const req = new Request("http://localhost/not-mcp");
    const res = await worker.fetch(req, {} as Env, {} as ExecutionContext);
    expect(res.status).toBe(404);
  });

  it("handles 20 concurrent requests with distinct inputs to prove complete statelessness", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User-${i + 1}`);

    const requests = names.map(async (name) => {
      const payload = {
        jsonrpc: "2.0",
        id: `req-${name}`,
        method: "tools/call",
        params: {
          name: "greet",
          arguments: { name },
        },
      };

      const req = new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "Host": "localhost",
        },
        body: JSON.stringify(payload),
      });

      const res = await worker.fetch(req, {} as Env, {} as ExecutionContext);
      const text = await res.text();
      console.log("STATUS:", res.status, "BODY:", text);

      let responseJson: any = null;
      try {
        responseJson = JSON.parse(text);
      } catch {
        const lines = text.split("\n");
        for (const line of lines) {
          if (line.startsWith("data:")) {
            try {
              responseJson = JSON.parse(line.replace("data:", "").trim());
            } catch {}
          }
        }
      }

      return { name, res, responseJson, text };
    });

    const results = await Promise.all(requests);

    for (const { name, res, responseJson, text } of results) {
      expect(res.status).toBe(200);
      const contentText = responseJson?.result?.content?.[0]?.text || text;
      expect(contentText).toContain(`Hello, ${name}!`);
    }
  });

  it("handles get_time tool correctly alongside greet", async () => {
    const payload = {
      jsonrpc: "2.0",
      id: "req-time",
      method: "tools/call",
      params: {
        name: "get_time",
        arguments: { timezone: "UTC" },
      },
    };

    const req = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "Host": "localhost",
      },
      body: JSON.stringify(payload),
    });

    const res = await worker.fetch(req, {} as Env, {} as ExecutionContext);
    expect(res.status).toBe(200);
    const text = await res.text();
      console.log("STATUS:", res.status, "BODY:", text);
    expect(text).toContain("Current time");
  });
});
