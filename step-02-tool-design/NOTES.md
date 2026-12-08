# Step 02: Designing Good Tools — NOTES

## Live MCP URL

https://learn-mcp-step-02.hassan-junejo.workers.dev/mcp

## KV namespace binding

- Binding: `NOTES`
- Namespace: `learn-mcp-step-02-notes`
- ID: `45c9951287404882aa578f9a154790c0`

## Verification

### Tool selection (Claude and ChatGPT)

Tested with five realistic, user-worded prompts (no tool names). The model picked the correct notes tool in every case:

- "Show me my notes" → `list_notes`
- "What did I write about Karachi Foods?" → `list_notes` then `get_note`
- "Log a call: Ali at Karachi Foods wants a price list Friday" → `create_note`
- "Delete the note about the price list" → `delete_note` (host showed a confirmation prompt because of `destructiveHint: true`)
- "Read me the full text of that note" → `get_note`

Both clients surfaced all four tools via on-demand loading; no tool was missed. The leading words of each description ("Use when the user wants to…") helped selection.

### Destructive confirmation

`delete_note` is annotated `destructiveHint: true`, `readOnlyHint: false`. Claude and ChatGPT both prompted for confirmation before calling it. Read tools (`list_notes`, `get_note`) did not prompt.

### Stateless / KV

Notes created in one request were readable in a follow-up request from a different Worker copy (KV eventually consistent; no missing notes observed within the test window).

### Tests

- `npm run typecheck` — passed (wrangler types + tsc --noEmit)
- `npm test` — 2 passed (404 path, tools/list exposes all four tools)

## Reflection

- What I learned: MCP tool design is the interface of the server — names, descriptions, schemas, granularity, annotations, and output shape together determine whether the model calls the tool correctly.
- What was hard: Keeping the schema tight without over-constraining (e.g., capping `limit` at 50) and making errors recoverable rather than throwing.
- What I will learn next on my own: How row-level security and tenant context (step 7) interact with these same tool patterns.