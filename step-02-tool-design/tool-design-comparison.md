# Good vs. Bad Tool Design — Step 02

The good design lives in `src/index.ts`. The bad design lives in `src/bad-design.ts`
and is a teaching artifact only — never ship it.

| Dimension | Bad design | Good design | Why good wins |
|---|---|---|---|
| Name | `manage_notes` | `list_notes`, `get_note`, `create_note`, `delete_note` | Clients load tools on demand by searching name + leading description words. "manage" matches nothing a user says, so the tool is invisible. |
| Granularity | One tool with `action` enum | Four separate tools | Each tool gets its own schema and annotations. A read and a delete are not treated alike; the host can gate the destructive one. |
| Input schema | `action: z.string()`, `payload: z.any()` | Tight: required fields, length limits, enums, `z.object(...)` wrapper | Invalid calls fail early with clear messages instead of reaching business logic. |
| Description | "manages notes" | "Use when the user wants to …" with searchable leading words | The model picks the right tool more often; fewer wrong calls and wasted tokens. |
| Output | Prose string only | `structuredContent` matching an output schema + short text summary | Code and widgets read structured data reliably; humans read prose. Neither parses the other's format. |
| Annotations | None | `readOnlyHint` / `destructiveHint` set correctly | Hosts use hints for confirmation prompts and permission choices. |
| Errors | `throw new Error(...)` | Error result with what happened + what to do next | The model can recover and retry; thrown exceptions give it nothing. |
| State | Module-level `Map` | Workers KV (`NOTES` binding) | Many Worker copies answer calls; memory is not shared. KV survives across copies. |

## Failure scenarios if the bad design ships

- **Invisible tool**: a user says "show my notes"; `manage_notes` never surfaces; the model says it can't help.
- **Ungated delete**: host cannot distinguish a read from a delete, so no confirmation prompt; a wrong call deletes data.
- **Silent corruption**: `payload: z.any()` lets garbage through; the server stores it and fails later in a confusing way.
- **Lost notes**: a note created on copy A is missing on copy B; users report intermittent data loss.
- **Unrecoverable failure**: "not found" throws; the model tells the user the server is down.
EOF
echo done