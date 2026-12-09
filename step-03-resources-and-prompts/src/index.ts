import { McpServer } from "@modelcontextprotocol/server";
import { ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

interface Env {
  NOTES: KVNamespace;
}

let notesKv: KVNamespace | undefined;

// ---------- Schemas ----------

const NoteSchema = z.object({
  id: z.string().min(1).max(64).describe("Unique note id"),
  title: z.string().min(1).max(120).describe("Short title for the note"),
  body: z.string().min(1).max(4000).describe("Note body text"),
  tags: z.array(z.string().min(1).max(32)).max(10).optional().describe("Optional tags"),
  createdAt: z.string().describe("ISO-8601 creation timestamp"),
  updatedAt: z.string().describe("ISO-8601 last-updated timestamp"),
});

type Note = z.infer<typeof NoteSchema>;

const ListNotesInput = z.object({
  limit: z.number().int().min(1).max(50).optional().describe("Max number of notes to return (default 20, max 50)"),
  cursor: z.string().optional().describe("Cursor returned by a previous list_notes call for the next page"),
});

const GetNoteInput = z.object({
  id: z.string().min(1).max(64).describe("The id of the note to fetch"),
});

const CreateNoteInput = z.object({
  title: z.string().min(1).max(120).describe("Short title for the note"),
  body: z.string().min(1).max(4000).describe("Note body text"),
  tags: z.array(z.string().min(1).max(32)).max(10).optional().describe("Optional tags (up to 10)"),
});

const DeleteNoteInput = z.object({
  id: z.string().min(1).max(64).describe("The id of the note to delete"),
});

// ---------- KV helpers ----------

const NOTE_KEY = (id: string) => `note:${id}`;
const INDEX_KEY = "notes:index";

async function readIndex(kv: KVNamespace): Promise<string[]> {
  const raw = await kv.get(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function writeIndex(kv: KVNamespace, ids: string[]): Promise<void> {
  await kv.put(INDEX_KEY, JSON.stringify(ids));
}

function newId(): string {
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function kvOrThrow(): KVNamespace {
  if (!notesKv) throw new Error("KV binding not initialized");
  return notesKv;
}

async function readNote(kv: KVNamespace, id: string): Promise<Note> {
  const raw = await kv.get(NOTE_KEY(id));
  if (!raw) throw new Error(`No note found with id "${id}".`);
  try {
    return NoteSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error(`The note with id "${id}" is stored but could not be read.`);
  }
}

async function listAllNotes(kv: KVNamespace): Promise<Note[]> {
  const ids = await readIndex(kv);
  const notes: Note[] = [];
  for (const id of ids) {
    try {
      notes.push(await readNote(kv, id));
    } catch {
      // skip corrupt/missing
    }
  }
  return notes;
}

// ---------- Handler factory ----------

const handler = createMcpHandler(() => {
  const server = new McpServer(
    { name: "learn-mcp-step-03", version: "1.0.0" },
    {
      capabilities: {
        resources: { listChanged: true },
        prompts: {},
      },
    }
  );

  // 1. list_notes
  server.registerTool(
    "list_notes",
    {
      description: "Use when the user wants to see, browse, or review their saved notes. Returns a page of short summaries (id, title, tags, dates) plus a cursor for the next page. Use get_note to fetch one note's full body.",
      inputSchema: ListNotesInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      outputSchema: z.object({
        notes: z.array(NoteSchema.pick({ id: true, title: true, tags: true, createdAt: true, updatedAt: true })),
        nextCursor: z.string().optional(),
        total: z.number(),
      }),
    },
    async ({ limit, cursor }) => {
      const kv = kvOrThrow();
      const pageSize = limit ?? 20;
      const ids = await readIndex(kv);
      const offset = cursor ? Math.max(0, ids.indexOf(cursor)) : 0;
      const pageIds = ids.slice(offset, offset + pageSize);
      const notes: Note[] = [];
      for (const id of pageIds) {
        try { notes.push(await readNote(kv, id)); } catch { /* skip */ }
      }
      const summaries = notes.map((n) => ({ id: n.id, title: n.title, tags: n.tags, createdAt: n.createdAt, updatedAt: n.updatedAt }));
      const nextOffset = offset + pageIds.length;
      const nextCursor = nextOffset < ids.length ? ids[nextOffset] : undefined;
      const result = { notes: summaries, nextCursor, total: ids.length };
      return {
        content: [{ type: "text", text: `Found ${summaries.length} of ${ids.length} note(s).${nextCursor ? " More available — pass nextCursor to continue." : ""}` }],
        structuredContent: result,
      };
    }
  );

  // 2. get_note
  server.registerTool(
    "get_note",
    {
      description: "Use when the user wants the full text of one specific note. Fetches a single note by its id, including its body. If you don't have the id, call list_notes first.",
      inputSchema: GetNoteInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      outputSchema: NoteSchema,
    },
    async ({ id }) => {
      const kv = kvOrThrow();
      let note: Note;
      try { note = await readNote(kv, id); } catch (e) {
        return { content: [{ type: "text", text: (e as Error).message }], isError: true };
      }
      return {
        content: [{ type: "text", text: `Note "${note.title}" (${note.id}): ${note.body.slice(0, 120)}${note.body.length > 120 ? "…" : ""}` }],
        structuredContent: note,
      };
    }
  );

  // 3. create_note
  server.registerTool(
    "create_note",
    {
      description: "Use when the user wants to save a new note, reminder, or call log. Creates a note with a title and body and returns the created note. Does not modify existing notes.",
      inputSchema: CreateNoteInput,
      annotations: { readOnlyHint: false, destructiveHint: false },
      outputSchema: NoteSchema,
    },
    async ({ title, body, tags }) => {
      const kv = kvOrThrow();
      const now = new Date().toISOString();
      const note: Note = { id: newId(), title, body, tags, createdAt: now, updatedAt: now };
      await kv.put(NOTE_KEY(note.id), JSON.stringify(note));
      const ids = await readIndex(kv);
      ids.unshift(note.id);
      await writeIndex(kv, ids);
      // notify connected clients that the resource list changed
      try { await server.sendResourceListChanged(); } catch { /* best-effort */ }
      return {
        content: [{ type: "text", text: `Created note "${note.title}" (${note.id}).` }],
        structuredContent: note,
      };
    }
  );

  // 4. delete_note
  server.registerTool(
    "delete_note",
    {
      description: "Use when the user explicitly asks to remove or delete a note. Permanently deletes the note with the given id. Confirm with the user before calling, because this cannot be undone.",
      inputSchema: DeleteNoteInput,
      annotations: { readOnlyHint: false, destructiveHint: true },
      outputSchema: z.object({ deleted: z.boolean(), id: z.string() }),
    },
    async ({ id }) => {
      const kv = kvOrThrow();
      const raw = await kv.get(NOTE_KEY(id));
      if (!raw) {
        return { content: [{ type: "text", text: `No note found with id "${id}", so nothing was deleted. Use list_notes to find the right id.` }], isError: true };
      }
      await kv.delete(NOTE_KEY(id));
      const ids = await readIndex(kv);
      await writeIndex(kv, ids.filter((x) => x !== id));
      try { await server.sendResourceListChanged(); } catch { /* best-effort */ }
      return { content: [{ type: "text", text: `Deleted note ${id}.` }], structuredContent: { deleted: true, id } };
    }
  );

  // Resources: note://{id}
  const noteTemplate = new ResourceTemplate("note://{id}", {
    list: async () => {
      const kv = kvOrThrow();
      const notes = await listAllNotes(kv);
      return {
        resources: notes.map((n) => ({
          uri: `note://${n.id}`,
          name: n.title,
          description: n.tags?.length ? `Tags: ${n.tags.join(", ")}` : undefined,
          mimeType: "application/json",
        })),
      };
    },
  });

  server.registerResource(
    "note",
    noteTemplate,
    { title: "Note", description: "A saved note, readable as a resource.", mimeType: "application/json" },
    async (uri, variables) => {
      const kv = kvOrThrow();
      const id = String(variables.id);
      let note: Note;
      try { note = await readNote(kv, id); } catch (e) {
        throw new Error((e as Error).message);
      }
      return {
        contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(note, null, 2) }],
      };
    }
  );

  // Prompt: summarize_notes
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Summarize the user's saved notes with key takeaways and action items.",
      argsSchema: z.object({
        tag: z.string().optional().describe("Optional tag to filter notes by"),
      }),
    },
    async ({ tag }) => {
      const kv = kvOrThrow();
      let notes = await listAllNotes(kv);
      if (tag) notes = notes.filter((n) => (n.tags ?? []).includes(tag));
      const listing = notes.map((n) => `- [${n.id}] ${n.title}: ${n.body}`).join("\n");
      const filterNote = tag ? ` (filtered to tag "${tag}")` : "";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please summarize the following notes${filterNote}. Provide key takeaways and concrete action items.\n\n${listing || "(no notes found)"}`,
            },
          },
        ],
      };
    }
  );

  return server;
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    notesKv = env.NOTES;
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return handler.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};
