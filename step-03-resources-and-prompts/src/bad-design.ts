// DELIBERATELY BAD DESIGN — teaching artifact only. Do not ship.
//
// Problems, one per line:
//  1. Vague name ("manage_notes") — on-demand tool loaders search names/leading
//     description words; "manage" matches nothing a user says.
//  2. One tool with an `action` enum — reads and deletes share one schema and
//     one annotation set, so the host cannot gate the destructive call.
//  3. Loose schema: `action: z.string()` and `payload: z.any()` accept anything,
//     so invalid calls are not rejected early.
//  4. No useful description — the model has no guidance on when to call it.
//  5. No annotations — hosts cannot tell this tool is destructive.
//  6. No structured output — only a prose string; widgets/clients must parse text.
//  7. Throws on errors — gives the model nothing recoverable.
//  8. State in a module-level Map — vanishes across Worker copies.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const store = new Map<string, unknown>();

export function registerBadTools(server: McpServer): void {
  server.registerTool(
    "manage_notes",
    {
      description: "manages notes",
      inputSchema: z.object({
        action: z.string(),
        payload: z.any().optional(),
      }),
    },
    async ({ action, payload }) => {
      if (action === "list") {
        return { content: [{ type: "text", text: JSON.stringify([...store.values()]) }] };
      }
      if (action === "get") {
        const n = store.get((payload as { id?: string })?.id ?? "");
        if (!n) throw new Error("not found");
        return { content: [{ type: "text", text: JSON.stringify(n) }] };
      }
      if (action === "create") {
        const id = String(Math.random());
        store.set(id, payload);
        return { content: [{ type: "text", text: "created " + id }] };
      }
      if (action === "delete") {
        store.delete((payload as { id?: string })?.id ?? "");
        return { content: [{ type: "text", text: "deleted" }] };
      }
      throw new Error("unknown action");
    }
  );
}
