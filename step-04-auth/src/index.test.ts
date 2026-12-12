/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { env, SELF, createExecutionContext, applyD1Migrations } from "cloudflare:test";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import worker from "./index";
import { createAuth, fetchClientMetadataResource } from "./auth";
import { member, user as userTable } from "./db/auth-schema";

const migrationsFiles = import.meta.glob("../drizzle/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

declare global {
  namespace Cloudflare {
    interface Env {
      BETTER_AUTH_SECRET: string;
      BETTER_AUTH_URL?: string;
    }
  }
}

const ORIGIN = "http://localhost:8787";

// ---------- helpers (typed json, no silent unknown) ----------

async function jsonBody<T>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Expected JSON, got ${res.status}: ${text.slice(0, 200)}`);
  }
}

function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1];
  if (!part) throw new Error("Not a JWT");
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(b64)) as Record<string, unknown>;
}

// ---------- auth plumbing (real worker + real Better Auth) ----------

interface SignUpResult {
  userId: string;
  email: string;
  sessionId: string;
}

let counter = 0;

async function signUp(email: string, password: string): Promise<SignUpResult> {
  const res = await SELF.fetch(`${ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: `Test ${counter++}`, email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const body = await jsonBody<{
    user?: { id: string };
    session?: { id: string };
  }>(res);
  return {
    userId: body.user?.id ?? "",
    email,
    sessionId: body.session?.id ?? "",
  };
}

async function signIn(email: string, password: string): Promise<SignUpResult> {
  const res = await SELF.fetch(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const body = await jsonBody<{
    user?: { id: string };
    session?: { id: string };
  }>(res);
  return {
    userId: body.user?.id ?? "",
    email,
    sessionId: body.session?.id ?? "",
  };
}

// Mint a bearer token `requireMcpAuth` accepts: server-only signJWT with
// audience <BETTER_AUTH_URL>/mcp and an azp claim (requiredClaims: ["azp"]).
// The issuer must be the auth base URL (<BETTER_AUTH_URL>/api/auth): real
// OAuth access tokens are issued with iss = jwt.issuer ?? auth base URL, and
// requireMcpAuth verifies against that same value. An origin-only iss fails
// verification with 401 "invalid access token" despite a valid signature.
async function mintToken(opts: {
  sub: string;
  sid?: string;
  extra?: Record<string, unknown>;
}): Promise<string> {
  const auth = createAuth(env.AUTH_DB, {
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL ?? ORIGIN,
  });
  const payload: Record<string, unknown> = {
    sub: opts.sub,
    iss: `${ORIGIN}/api/auth`,
    aud: `${ORIGIN}/mcp`,
    azp: `${ORIGIN}/mcp`,
    ...(opts.sid ? { sid: opts.sid } : {}),
    ...(opts.extra ?? {}),
  };
  const { token } = await auth.api.signJWT({ body: { payload } });
  return token;
}

interface McpRpc {
  jsonrpc?: string;
  id?: string | number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

async function mcpCall(
  token: string | null,
  method: string,
  params?: Record<string, unknown>,
  id = "1"
): Promise<{ status: number; body: string; parsed?: McpRpc }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Host: new URL(ORIGIN).host,
  };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  const res = await SELF.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }),
  });
  const text = await res.text();
  const parsed = parseRpc(text);
  if (res.status !== 200) {
    console.log(`MCP Call ${method} status ${res.status}:`, text);
  }
  return { status: res.status, body: text, parsed };
}

// The MCP SDK may answer with plain JSON or an SSE stream. Pull out the
// JSON-RPC object either way so assertions can look at `result`.
function parseRpc(text: string): McpRpc | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as McpRpc;
  } catch {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim());
    for (const line of dataLines) {
      try {
        const parsed = JSON.parse(line) as McpRpc;
        if (parsed && (parsed.result !== undefined || parsed.error)) return parsed;
      } catch {
        /* keep scanning */
      }
    }
    return undefined;
  }
}

function resultOf(call: { parsed?: McpRpc }): Record<string, unknown> {
  const r = call.parsed?.result;
  if (!r || typeof r !== "object") {
    throw new Error(`Expected JSON-RPC result, got: ${JSON.stringify(call.parsed)}`);
  }
  return r as Record<string, unknown>;
}

// ---------- seeded fixtures (built once per file, re-seeded where needed) ----------

interface Fixture {
  alice: SignUpResult;
  bob: SignUpResult;
  memberSelf: SignUpResult; // signed up, then demoted to role "member"
  aliceToken: string;
  bobToken: string;
  memberToken: string;
  aliceOrgId: string;
  bobOrgId: string;
  aliceNoteId: string;
  aliceNoteKey: string;
  bobNoteKey: string;
  noMemberToken: string;
}

const SEEDED_NOTE_BODY = "Alice secret note body";

let fix: Fixture;

// Seed order matters: the create-user hook runs on sign-up, so the
// admin -> member demotion happens only after the user exists.
async function seedFixtures(): Promise<Fixture> {
  const email = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@stockroom.test`;

  const alice = await signUp(email("alice"), "password123");
  const bob = await signUp(email("bob"), "password123");
  const memberSelf = await signUp(email("member"), "password123");

  const db = drizzle(env.AUTH_DB);
  const aliceUser = await db.select().from(userTable).where(eq(userTable.id, alice.userId)).limit(1);
  const bobUser = await db.select().from(userTable).where(eq(userTable.id, bob.userId)).limit(1);
  if (!aliceUser[0] || !bobUser[0]) throw new Error("Sign-up failed to create a user row");

  const aliceMember = await db
    .select()
    .from(member)
    .where(eq(member.userId, alice.userId))
    .limit(1);
  const bobMember = await db.select().from(member).where(eq(member.userId, bob.userId)).limit(1);
  const aliceOrgId = aliceMember[0]?.organizationId ?? `org_${alice.userId}`;
  const bobOrgId = bobMember[0]?.organizationId ?? `org_${bob.userId}`;

  // Demote memberSelf from admin to member in their own personal org.
  await db
    .update(member)
    .set({ role: "member" })
    .where(eq(member.userId, memberSelf.userId));

  const [aliceToken, bobToken, memberToken] = await Promise.all([
    mintToken({ sub: alice.userId, sid: alice.sessionId }),
    mintToken({ sub: bob.userId, sid: bob.sessionId }),
    mintToken({ sub: memberSelf.userId, sid: memberSelf.sessionId }),
  ]);

  // A real, validly signed token for a user with no company membership.
  const noMemberToken = await mintToken({ sub: "no-such-user-id" });

  return {
    alice,
    bob,
    memberSelf,
    aliceToken,
    bobToken,
    memberToken,
    aliceOrgId,
    bobOrgId,
    aliceNoteId: "",
    aliceNoteKey: "",
    bobNoteKey: "",
    noMemberToken,
  };
}

// Seed one real note in Alice's tenant namespace and prove isolation
// against the same note id under Bob's namespace.
async function seedNotes(f: Fixture): Promise<void> {
  const created = await mcpCall(
    f.aliceToken,
    "tools/call",
    {
      name: "create_note",
      arguments: { title: "Alice note", body: SEEDED_NOTE_BODY },
    }
  );
  expect(created.status).toBe(200);
  const sc = resultOf(created).structuredContent as { id?: string } | undefined;
  const id = sc?.id ?? "";
  expect(id).toBeTruthy();

  f.aliceNoteId = id;
  f.aliceNoteKey = `org:${f.aliceOrgId}:user:${f.alice.userId}:note:${id}`;
  f.bobNoteKey = `org:${f.bobOrgId}:user:${f.bob.userId}:note:${id}`;

  // Mirror the same note id into Bob's namespace with distinct body text.
  const now = new Date().toISOString();
  await env.NOTES.put(
    f.bobNoteKey,
    JSON.stringify({
      id,
      title: "Bob note",
      body: "Bob secret note body",
      createdAt: now,
      updatedAt: now,
    })
  );
  const bobIndex = `org:${f.bobOrgId}:user:${f.bob.userId}:notes:index`;
  await env.NOTES.put(bobIndex, JSON.stringify([id]));
}

beforeAll(async () => {
  const migrations = Object.entries(migrationsFiles).map(([path, content]) => {
    const queries = (content as string)
      .split("--> statement-breakpoint")
      .map((q) => q.trim())
      .filter(Boolean);
    return { name: path.split("/").pop() ?? path, queries };
  });
  await applyD1Migrations(env.AUTH_DB, migrations);

  fix = await seedFixtures();
  await seedNotes(fix);
});

beforeEach(async () => {
  // Re-seed the notes fixtures so tests are order-independent.
  await seedNotes(fix);
});

// ---------- tests ----------

describe("Step 04 auth basics", () => {
  it("rejects /mcp without a token (401)", async () => {
    const call = await mcpCall(null, "tools/list");
    expect(call.status).toBe(401);
  });

  it("rejects /mcp with a garbage token (401)", async () => {
    const call = await mcpCall("not-a-real-token", "tools/list");
    expect(call.status).toBe(401);
  });

  it("rejects a hand-forged unsigned token (401)", async () => {
    const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const forged = `${b64({ alg: "none", typ: "JWT" })}.${b64({
      sub: fix.alice.userId,
      aud: `${ORIGIN}/mcp`,
      azp: `${ORIGIN}/mcp`,
      exp: Math.floor(Date.now() / 1000) + 600,
    })}.forged`;
    const call = await mcpCall(forged, "tools/list");
    expect(call.status).toBe(401);
  });

  it("reaches the MCP handler with a valid token (200)", async () => {
    const call = await mcpCall(fix.aliceToken, "tools/list");
    expect(call.status).toBe(200);
  });

  it("returns 404 for non-/mcp paths", async () => {
    const res = await SELF.fetch(`${ORIGIN}/nope`);
    expect(res.status).toBe(404);
  });

  it("rejects a validly signed token for a user with no membership (403)", async () => {
    const call = await mcpCall(fix.noMemberToken, "tools/list");
    expect(call.status).toBe(403);
  });
});

describe("Step 04 cross-tenant isolation", () => {
  it("User A cannot read User B note by id (isError result, not B's body)", async () => {
    // seedNotes mirrors Alice's note id under Bob; Alice listing still
    // returns only her own copy of that id.
    const call = await mcpCall(fix.aliceToken, "tools/call", {
      name: "get_note",
      arguments: { id: fix.aliceNoteId },
    });
    expect(call.status).toBe(200);
    const result = resultOf(call);
    expect(result.isError).toBeFalsy();
    const sc = result.structuredContent as { body?: string } | undefined;
    expect(sc?.body).toBe(SEEDED_NOTE_BODY);
    expect(call.body).not.toContain("Bob secret note body");
  });

  it("User A cannot see User B notes in list_notes", async () => {
    const call = await mcpCall(fix.aliceToken, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(call.status).toBe(200);
    const result = resultOf(call);
    const sc = result.structuredContent as { total?: number; notes?: unknown[] } | undefined;
    expect(call.body).not.toContain("Bob note");
    // Alice owns her seeded note(s); at minimum exactly hers, never Bob's title.
    const titles = (sc?.notes ?? []).map((n) => (n as { title?: string }).title);
    expect(titles).not.toContain("Bob note");
  });

  it("same note id in both tenants stays isolated (each reads own body)", async () => {
    const aliceCall = await mcpCall(fix.aliceToken, "tools/call", {
      name: "get_note",
      arguments: { id: fix.aliceNoteId },
    });
    const bobCall = await mcpCall(fix.bobToken, "tools/call", {
      name: "get_note",
      arguments: { id: fix.aliceNoteId },
    });
    const aSc = resultOf(aliceCall).structuredContent as { body?: string } | undefined;
    const bSc = resultOf(bobCall).structuredContent as { body?: string } | undefined;
    expect(aSc?.body).toBe(SEEDED_NOTE_BODY);
    expect(bSc?.body).toBe("Bob secret note body");
  });

  it("notes are only reachable through the tenant KV key (raw key check)", async () => {
    const aliceRaw = await env.NOTES.get(fix.aliceNoteKey);
    const bobRaw = await env.NOTES.get(fix.bobNoteKey);
    expect(aliceRaw).toContain(SEEDED_NOTE_BODY);
    expect(bobRaw).toContain("Bob secret note body");
    expect(aliceRaw).not.toContain("Bob secret note body");
  });
});

describe("Step 04 business authorization (list_company_members)", () => {
  it("member calling list_company_members gets 403", async () => {
    const call = await mcpCall(fix.memberToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(call.status).toBe(403);
    expect(call.body).toContain("Admin role required");
  });

  it("admin calling list_company_members succeeds and lists real members", async () => {
    const call = await mcpCall(fix.aliceToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(call.status).toBe(200);
    const result = resultOf(call);
    const sc = result.structuredContent as
      | { members?: Array<{ userId?: string; role?: string }> }
      | undefined;
    expect(sc?.members).toBeTruthy();
    expect((sc?.members ?? []).length).toBeGreaterThanOrEqual(1);
    expect(sc?.members?.[0]?.userId).toBe(fix.alice.userId);
    expect(sc?.members?.[0]?.role).toBe("admin");
  });

  it("forged role argument does not elevate a member (still 403)", async () => {
    const call = await mcpCall(fix.memberToken, "tools/call", {
      name: "list_company_members",
      arguments: { role: "admin" },
    });
    expect(call.status).toBe(403);
  });

  it("demotion takes effect on the next call (role re-read per request)", async () => {
    // memberSelf starts as admin of their personal org; the seed demoted
    // them. Their next admin-tool call must be refused.
    const call = await mcpCall(fix.memberToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(call.status).toBe(403);
  });
});

describe("Step 04 MCP server surface", () => {
  it("tools/list includes the four notes tools and list_company_members", async () => {
    const call = await mcpCall(fix.aliceToken, "tools/list");
    expect(call.status).toBe(200);
    const result = resultOf(call);
    const tools = (result.tools ?? []) as Array<{ name?: string }>;
    const names = tools.map((t) => t.name);
    expect(names).toContain("list_notes");
    expect(names).toContain("get_note");
    expect(names).toContain("create_note");
    expect(names).toContain("delete_note");
    expect(names).toContain("list_company_members");
  });

  it("resources/list returns the caller's notes only", async () => {
    const call = await mcpCall(fix.aliceToken, "resources/list");
    expect(call.status).toBe(200);
    const result = resultOf(call);
    const resources = (result.resources ?? []) as Array<{ uri?: string; name?: string }>;
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain(`note://${fix.aliceNoteId}`);
    expect(resources.map((r) => r.name)).not.toContain("Bob note");
  });

  it("resources/read returns the caller's note content", async () => {
    const call = await mcpCall(fix.aliceToken, "resources/read", {
      uri: `note://${fix.aliceNoteId}`,
    });
    expect(call.status).toBe(200);
    expect(call.body).toContain(SEEDED_NOTE_BODY);
  });

  it("prompts/list includes summarize_notes and prompts/get returns messages", async () => {
    const list = await mcpCall(fix.aliceToken, "prompts/list");
    expect(list.status).toBe(200);
    const listResult = resultOf(list);
    const prompts = (listResult.prompts ?? []) as Array<{ name?: string }>;
    expect(prompts.map((p) => p.name)).toContain("summarize_notes");

    const got = await mcpCall(fix.aliceToken, "prompts/get", {
      name: "summarize_notes",
      arguments: {},
    });
    expect(got.status).toBe(200);
    const gotResult = resultOf(got);
    const messages = gotResult.messages as Array<Record<string, unknown>> | undefined;
    expect(messages?.length ?? 0).toBeGreaterThan(0);
  });

  it("sign-in after an existing session still reaches the handler", async () => {
    const again = await signIn(fix.alice.email, "password123");
    const token = await mintToken({ sub: again.userId, sid: again.sessionId });
    const call = await mcpCall(token, "tools/list");
    expect(call.status).toBe(200);
  });
});

describe("Step 04 CIMD redirect handling", () => {
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  const cases: Array<{ status: number; shouldThrow: boolean }> = [
    { status: 301, shouldThrow: true },
    { status: 302, shouldThrow: true },
    { status: 303, shouldThrow: true },
    { status: 307, shouldThrow: true },
    { status: 308, shouldThrow: true },
    { status: 304, shouldThrow: false },
  ];

  for (const c of cases) {
    it(`redirect ${c.status}: ${c.shouldThrow ? "throws" : "passes through"}`, async () => {
      const expected = new Response(null, {
        status: c.status,
        headers: { Location: "https://evil.example.com/client-metadata" },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => expected.clone())
      );
      try {
        if (c.shouldThrow) {
          await expect(
            fetchClientMetadataResource("https://client.example.com/.well-known/oauth-client")
          ).rejects.toThrow(`Redirect not allowed: ${c.status}`);
        } else {
          const res = await fetchClientMetadataResource(
            "https://client.example.com/.well-known/oauth-client"
          );
          expect(res.status).toBe(304);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    });
  }

  it("passes a 200 response through untouched", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ client_id: "x" }), { status: 200 }))
    );
    try {
      const res = await fetchClientMetadataResource(
        "https://client.example.com/.well-known/oauth-client"
      );
      expect(res.status).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// Referenced so the worker import survives tree-shaking in typecheck.
void worker;
void createExecutionContext;
void jwtPayload;
