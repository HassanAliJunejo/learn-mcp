import { z } from "zod";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createAuth } from "./auth";
import { createMcpHandler } from "agents/mcp/server";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { requireMcpAuth } from "@better-auth/mcp";
import { session as sessionTable, member } from "./db/auth-schema";


interface Env {
  NOTES: KVNamespace;
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
}

interface UserContext {
  userId: string;
  orgId: string;
  role: string;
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

// ---------- KV helpers (tenant-scoped) ----------

function noteKey(orgId: string, userId: string, id: string): string {
  return `org:${orgId}:user:${userId}:note:${id}`;
}

function indexKey(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:notes:index`;
}

async function readIndex(kv: KVNamespace, orgId: string, userId: string): Promise<string[]> {
  const raw = await kv.get(indexKey(orgId, userId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function writeIndex(kv: KVNamespace, orgId: string, userId: string, ids: string[]): Promise<void> {
  await kv.put(indexKey(orgId, userId), JSON.stringify(ids));
}

function newId(): string {
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function kvOrThrow(): KVNamespace {
  if (!notesKv) throw new Error("KV binding not initialized");
  return notesKv;
}

async function readNote(kv: KVNamespace, orgId: string, userId: string, id: string): Promise<Note> {
  const raw = await kv.get(noteKey(orgId, userId, id));
  if (!raw) throw new Error(`No note found with id "${id}".`);
  return NoteSchema.parse(JSON.parse(raw));
}

async function listAllNotes(kv: KVNamespace, orgId: string, userId: string): Promise<Note[]> {
  const ids = await readIndex(kv, orgId, userId);
  const notes: Note[] = [];
  for (const id of ids) {
    try { notes.push(await readNote(kv, orgId, userId, id)); } catch { /* skip missing */ }
  }
  return notes;
}

// ---------- Better Auth helpers ----------

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function resourceIdentifier(env: Env): string {
  return `${trimTrailingSlashes(env.BETTER_AUTH_URL ?? "")}/mcp`;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function resolveUserContext(
  env: Env,
  claims: { sub?: unknown; sid?: unknown }
): Promise<UserContext | Response> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  if (!userId) {
    return jsonResponse(401, { error: "Unauthorized. Valid Bearer token required." });
  }

  const db = drizzle(env.AUTH_DB);

  // Prefer the company chosen when the user connected. Better Auth stores it
  // on the session, and the verified access token carries that session id.
  let preferredOrgId: string | null = null;
  if (typeof claims.sid === "string" && claims.sid) {
    const [activeSession] = await db
      .select({ activeOrganizationId: sessionTable.activeOrganizationId })
      .from(sessionTable)
      .where(eq(sessionTable.id, claims.sid))
      .limit(1);
    preferredOrgId = activeSession?.activeOrganizationId ?? null;
  }

  // Current role always comes from the membership table on this request.
  // If the session names an active company, use that row; otherwise use the
  // user's earliest membership. The userId filter prevents cross-user reads.
  let membershipRows = await db
    .select({ organizationId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, userId))
    .orderBy(member.createdAt)
    .limit(10);

  if (preferredOrgId) {
    membershipRows = [
      ...membershipRows.filter((row) => row.organizationId === preferredOrgId),
      ...membershipRows.filter((row) => row.organizationId !== preferredOrgId),
    ];
  }

  const membership = membershipRows[0];
  if (!membership) {
    return jsonResponse(403, {
      error: "Forbidden. User is not a member of any company.",
    });
  }

  return {
    userId,
    orgId: membership.organizationId,
    role: membership.role,
  };
}

const loginPageHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in — Stockroom notes MCP</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 420px; margin: 48px auto; padding: 0 16px; }
    label { display: block; margin: 12px 0 4px; font-weight: 600; }
    input { width: 100%; padding: 10px; box-sizing: border-box; }
    button { margin-top: 16px; padding: 10px 14px; }
    .error { color: #b00020; white-space: pre-wrap; }
  </style>
</head>
<body>
  <h1>Sign in to Stockroom notes MCP</h1>
  <p id="mode-note">Use your Stockroom account to continue to your MCP client.</p>
  <form id="auth-form">
    <div id="name-field" hidden>
      <label for="name">Name</label>
      <input id="name" name="name" autocomplete="name" />
    </div>
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="email" required />
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required />
    <button id="submit-button" type="submit">Sign in</button>
  </form>
  <p>
    <button id="toggle-mode" type="button">Create an account instead</button>
  </p>
  <p id="error" class="error" role="alert"></p>
  <script>
    const params = new URLSearchParams(window.location.search);
    const oauthQuery = window.location.search.replace(/^\\?/, "");
    const errorEl = document.getElementById("error");
    const form = document.getElementById("auth-form");
    const submitButton = document.getElementById("submit-button");
    const toggleButton = document.getElementById("toggle-mode");
    const nameField = document.getElementById("name-field");
    const nameInput = document.getElementById("name");
    const emailInput = document.getElementById("email");
    const passwordInput = document.getElementById("password");
    const modeNote = document.getElementById("mode-note");
    let mode = params.get("prompt") === "create" ? "sign-up" : "sign-in";

    function renderMode() {
      const signingUp = mode === "sign-up";
      submitButton.textContent = signingUp ? "Create account" : "Sign in";
      toggleButton.textContent = signingUp ? "Sign in instead" : "Create an account instead";
      nameField.hidden = !signingUp;
      nameInput.required = signingUp;
      passwordInput.autocomplete = signingUp ? "new-password" : "current-password";
      modeNote.textContent = signingUp
        ? "Create your Stockroom account to continue to your MCP client."
        : "Use your Stockroom account to continue to your MCP client.";
    }

    async function continueAfterAuth() {
      const res = await fetch("/api/auth/oauth2/continue", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
      });
      const data = await res.json().catch(() => ({}));
      if (data && data.redirect && data.url) {
        window.location.href = data.url;
        return true;
      }
      if (!res.ok) throw new Error(data && data.message ? data.message : "Could not continue sign-in.");
      return false;
    }

    toggleButton.addEventListener("click", () => {
      mode = mode === "sign-up" ? "sign-in" : "sign-up";
      errorEl.textContent = "";
      renderMode();
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorEl.textContent = "";
      submitButton.disabled = true;
      try {
        const isSignUp = mode === "sign-up";
        const body = isSignUp
          ? { name: nameInput.value.trim(), email: emailInput.value.trim(), password: passwordInput.value, oauth_query: oauthQuery }
          : { email: emailInput.value.trim(), password: passwordInput.value, oauth_query: oauthQuery };
        const res = await fetch(isSignUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (data && data.redirect && data.url) {
          window.location.href = data.url;
          return;
        }
        if (!res.ok) {
          throw new Error(data && data.message ? data.message : "Sign-in failed. Check your email and password.");
        }
        await continueAfterAuth();
      } catch (error) {
        errorEl.textContent = error && error.message ? error.message : "Sign-in failed.";
      } finally {
        submitButton.disabled = false;
      }
    });

    renderMode();
  </script>
</body>
</html>`;

const consentPageHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Approve access — Stockroom notes MCP</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 520px; margin: 48px auto; padding: 0 16px; }
    button { margin: 16px 8px 0 0; padding: 10px 14px; }
    .error { color: #b00020; white-space: pre-wrap; }
  </style>
</head>
<body>
  <h1>Approve MCP client access</h1>
  <p id="summary">Your MCP client is requesting access to your Stockroom notes.</p>
  <p>
    <button id="approve" type="button">Approve</button>
    <button id="deny" type="button">Deny</button>
  </p>
  <p id="error" class="error" role="alert"></p>
  <script>
    const oauthQuery = window.location.search.replace(/^\\?/, "");
    const errorEl = document.getElementById("error");
    const approveButton = document.getElementById("approve");
    const denyButton = document.getElementById("deny");

    async function submitConsent(accept) {
      errorEl.textContent = "";
      approveButton.disabled = true;
      denyButton.disabled = true;
      try {
        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accept, oauth_query: oauthQuery }),
        });
        const data = await res.json().catch(() => ({}));
        if (data && data.redirect && data.url) {
          window.location.href = data.url;
          return;
        }
        if (!res.ok) throw new Error(data && data.message ? data.message : "Could not complete consent.");
        errorEl.textContent = "The authorization server did not return a redirect. Please try connecting again.";
      } catch (error) {
        errorEl.textContent = error && error.message ? error.message : "Could not complete consent.";
      } finally {
        approveButton.disabled = false;
        denyButton.disabled = false;
      }
    }

    approveButton.addEventListener("click", () => submitConsent(true));
    denyButton.addEventListener("click", () => submitConsent(false));
  </script>
</body>
</html>`;

// ---------- Handler factory (request-scoped user context) ----------

function createHandler(user: UserContext, env: Env) {
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: "learn-mcp-step-04", version: "1.0.0" },
      {
        capabilities: {
          resources: { listChanged: true },
          prompts: {},
        },
      }
    );

    const { orgId, userId } = user;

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
        const ids = await readIndex(kv, orgId, userId);
        const offset = cursor ? Math.max(0, ids.indexOf(cursor)) : 0;
        const pageIds = ids.slice(offset, offset + pageSize);
        const notes: Note[] = [];
        for (const id of pageIds) {
          try { notes.push(await readNote(kv, orgId, userId, id)); } catch { /* skip */ }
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
        try { note = await readNote(kv, orgId, userId, id); } catch (e) {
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
        await kv.put(noteKey(orgId, userId, note.id), JSON.stringify(note));
        const ids = await readIndex(kv, orgId, userId);
        ids.unshift(note.id);
        await writeIndex(kv, orgId, userId, ids);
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
        const raw = await kv.get(noteKey(orgId, userId, id));
        if (!raw) {
          return { content: [{ type: "text", text: `No note found with id "${id}", so nothing was deleted. Use list_notes to find the right id.` }], isError: true };
        }
        await kv.delete(noteKey(orgId, userId, id));
        const ids = await readIndex(kv, orgId, userId);
        await writeIndex(kv, orgId, userId, ids.filter((x) => x !== id));
        try { await server.sendResourceListChanged(); } catch { /* best-effort */ }
        return { content: [{ type: "text", text: `Deleted note ${id}.` }], structuredContent: { deleted: true, id } };
      }
    );

    // Resources
    const noteTemplate = new ResourceTemplate("note://{id}", {
      list: async () => {
        const kv = kvOrThrow();
        const notes = await listAllNotes(kv, orgId, userId);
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
        try { note = await readNote(kv, orgId, userId, id); } catch (e) {
          throw new Error((e as Error).message);
        }
        return {
          contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(note, null, 2) }],
        };
      }
    );

    // Prompt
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
        let notes = await listAllNotes(kv, orgId, userId);
        if (tag) notes = notes.filter((n) => (n.tags ?? []).includes(tag));
        const listing = notes.map((n) => `- [${n.id}] ${n.title}: ${n.body}`).join("\n");
        const filterNote = tag ? ` (filtered to tag "${tag}")` : "";
        return {
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Please summarize the following notes${filterNote}. Provide key takeaways and action items.\n\n${listing || "(no notes found)"}`,
              },
            },
          ],
        };
      }
    );

    // 5. list_company_members (admin-only)
    server.registerTool(
      "list_company_members",
      {
        description: "Admin-only. Lists members of the caller's company. Returns member user IDs and roles.",
        inputSchema: z.object({ role: z.string().optional().describe("Forged role attempt; ignored") }),
        annotations: { readOnlyHint: true, destructiveHint: false },
        outputSchema: z.object({ members: z.array(z.object({ userId: z.string(), role: z.string() })) }),
      },
      async () => {
        // Use D1 and Better Auth context to list company members
        // Build the D1 query using env.db - this queries the member table
        // scoped by the user's orgId from their membership context
        const db = drizzle(env.AUTH_DB);

        const members = await db
          .select({ userId: member.userId, role: member.role })
          .from(member)
          .where(eq(member.organizationId, user.orgId))
          .orderBy(member.createdAt);

        return {
          content: [{ type: "text", text: `Found ${members.length} member(s).` }],
          structuredContent: { members },
        };
      }
    );

    return server;
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    notesKv = env.NOTES;

    const url = new URL(request.url);
    const pathname = url.pathname;

    // Better Auth is built per request from the Worker's bindings/secrets.
    // If the auth env is missing the server fails closed: /mcp returns 401
    // and no auth route is mounted.
    const effectiveAuthUrl = (env.BETTER_AUTH_URL as string) || url.origin;
    const hasAuthEnv = Boolean(env.AUTH_DB && env.BETTER_AUTH_SECRET && effectiveAuthUrl);
    const auth = hasAuthEnv
      ? createAuth(env.AUTH_DB, {
          BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET as string,
          BETTER_AUTH_URL: effectiveAuthUrl,
        })
      : null;

    // Better Auth serves everything else: sign-in/sign-up, /oauth2/* endpoints,
    // JWKS, and the /.well-known discovery documents (authorization server
    // metadata + protected-resource metadata) through the plugins' onRequest
    // hooks inside auth.handler. These must be reachable without a Bearer
    // token, so they are routed before the /mcp gate.
    if (auth && (pathname.startsWith("/api/auth") || pathname.startsWith("/.well-known") || pathname === "/jwks")) {
      return auth.handler(request);
    }

    // Browser pages the MCP plugin redirects to during sign-in and consent.
    if (pathname === "/login") {
      return new Response(loginPageHtml, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    if (pathname === "/consent") {
      return new Response(consentPageHtml, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
      if (!auth) {
        return jsonResponse(401, { error: "Unauthorized. Valid Bearer token required." });
      }

      // requireMcpAuth verifies the Bearer access token (signature, issuer,
      // audience, expiry) and returns the RFC 9728 401 with discovery info
      // when it is missing or invalid. The resource must be passed explicitly:
      // tokens are issued bound to <BETTER_AUTH_URL>/mcp, while the wrapper's
      // default audience is the auth base URL (<BETTER_AUTH_URL>/api/auth).
      return requireMcpAuth(
        auth,
        async (req, claims) => {
          // Verified claims in; company + current role read fresh from D1
          // on every request (never trusted from the token or tool args).
          const userContext = await resolveUserContext(env, claims);
          if (userContext instanceof Response) {
            return userContext;
          }

          notesKv = env.NOTES;

          // Business authorization: admin-only tool enforcement.
          // Role comes only from the membership row read on this request.
          try {
            interface JsonRpcRequest {
              method?: string;
              params?: { name?: string; arguments?: Record<string, unknown> };
            }
            const cloned = req.clone();
            const body = (await cloned.json().catch(() => null)) as JsonRpcRequest | null;
            if (body && body.method === "tools/call" && body.params && body.params.name === "list_company_members") {
              if (userContext.role !== "admin") {
                return jsonResponse(403, { error: "Forbidden. Admin role required." });
              }
            }
          } catch {
            // ignore parse errors; let handler deal
          }

          try {
            const handler = createHandler(userContext, env);
            return await handler.fetch(req);
          } catch (e) {
            console.error("MCP handler error:", e);
            return jsonResponse(500, { error: (e as Error).message, stack: (e as Error).stack });
          }
        },
        { resource: resourceIdentifier(env) }
      )(request);
    }

    return new Response("Not Found", { status: 404 });
  },
};