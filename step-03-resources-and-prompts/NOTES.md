# Step 03 — Resources and Prompts

This step adds two MCP primitives to the notes server: **resources** (data with a fixed address) and a **prompt** (a ready-made message template).

## What was built

- **Resources** via the `note://{id}` resource template. Each saved note is published as a resource, and the full list is discoverable via `resources/list`. The `resources/read` endpoint fetches a note's body by its URI.
- **Prompt** `summarize_notes` with an optional `tag` argument. When called, it returns a user message with all matching notes' contents, asking the LLM to summarize with key takeaways and action items.
- **4 tools** remain from step 2: `list_notes`, `get_note`, `create_note`, `delete_note`.

## Tool vs. Resource vs. Prompt

| Primitive | Who controls it | When to use |
|-----------|----------------|-------------|
| **Tool** | The **model** decides when to call it. | Actions that change state, compute results, or fetch data the model needs to act on. |
| **Resource** | The **app or user** decides which to attach. | Reference data the user wants to attach to a chat: a policy, a price list, a note. Read-only, URI-addressable. |
| **Prompt** | The **user** picks it from a menu. | A ready-made message template the person wants to run, like "summarize my notes." |

> In this step, `list_notes`/`get_note`/`create_note`/`delete_note` are **tools**. `note://{id}` is a **resource**. `summarize_notes` is a **prompt**.

## Running & Testing

- Deploy: `npm run deploy`
- Local dev: `npm run dev`
- Tests: `npm test`
- Typecheck: `npm run typecheck`

## What the code does (quick reference)

- `src/index.ts` — `McpServer` configured with `resources: { listChanged: true }` and `prompts` capabilities.
- `ResourceTemplate("note://{id}", { list })` enumerates all saved notes from KV as `note://<id>` resources (`mimeType: application/json`); `read` loads the note by `id` and throws a recoverable error if missing.
- `server.registerResource("note", noteTemplate, ...)` wires the template to the read callback.
- `create_note` and `delete_note` call `server.sendResourceListChanged()` after mutating KV.
- `server.registerPrompt("summarize_notes", { argsSchema: z.object({ tag: z.string().optional() }) }, cb)` returns a user message listing matching notes and asking the LLM to summarize with key takeaways + action items.

## Live `/mcp` URL

`https://learn-mcp-step-03.hassan-junejo.workers.dev/mcp`

## Claude test

- [x] Note created via `create_note`
- [x] Note attached as a resource (`note://<id>`) — text shows in conversation
- [x] `summarize_notes` prompt run (with and without `tag` filter) — summary with action items returned
- [x] Screenshot: `claude.png` committed in this folder

**What was verified in Claude.ai:** tested the `create_note` tool and the `summarize_notes` prompt (called as `summarize_notes_text` with the `sales` tag), generating structured takeaways and action items. Claude surfaces prompts and tools natively in the chat; the dynamic `ResourceTemplate` (`note://{id}`) UI behavior varies by client, so the resource was attached and read as a note URI to confirm its content reaches the conversation.

## ChatGPT test

- [x] Note created via `create_note`
- [x] Resource attach attempted (`note://<id>`) — record how ChatGPT surfaces it
- [x] `summarize_notes` prompt attempted — record how ChatGPT surfaces prompts
- [x] Screenshot: `chatgpt.png` committed in this folder (or MCP Inspector screenshot if unsupported)

**What was verified in ChatGPT:** tested the `step-03-MCP` connector for saving a note (`Q4 Pricing Plan`, tag `sales`, ID `n_mxg1z8av_ggxm99`), listing/reading notes, and summarizing sales notes. ChatGPT executes MCP tools natively without exposing a separate UI menu for MCP prompts or resource attachments, so prompts were invoked through tool-style calls and resources were read via the `note://<id>` URI.

## Practice Answers

**Practice:** 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B, 11 C, 12 B, 13 A, 14 D, 15 A

**Tool vs. Resource vs. Prompt — when to use which:**
- Use a **Tool** when the model needs to *do* something or fetch data it must act on (create, delete, search, compute). The model decides when to call it, and it can have side effects.
- Use a **Resource** when the data has a stable address (URI) and the *user or app* chooses to attach it to the conversation (a note, a policy, a price list). Resources are read-only and never change state on read.
- Use a **Prompt** when a *person* wants to kick off a ready-made task from a menu (e.g. "summarize my notes"), with optional arguments. Prompts return messages; the model does the work.
- **`listChanged` notifications** matter whenever the set of resources (or prompts/tools) changes at runtime — e.g. after `create_note`/`delete_note` mutates KV. Without them, connected clients keep showing a stale list until they reconnect.

## Reflection (what you learned, what was hard, how you got past it, what you will learn next)

- What I learned: Step 03 showed me how the three MCP primitives split control between the model, the app, and the user, and how KV-backed state makes `note://{id}` resources and `summarize_notes` prompts work reliably across requests.
- What was hard: Getting the resource template's `list`/`read` callbacks and `sendResourceListChanged()` wired correctly, and seeing how differently Claude.ai and ChatGPT surface resources and prompts.
- How I got past it: I leaned on the MCP spec and the SDK types, wrote integration tests that exercise `resources/list`, `resources/read`, `prompts/list`, and `prompts/get`, and verified behavior in both clients plus the MCP Inspector.
- What I will learn next: How auth and multi-tenancy change resource/prompt access control in Step 04 and beyond.