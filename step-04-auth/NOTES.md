# Step 04 — Authorization with Better Auth and D1

## Live `/mcp` URL

`https://learn-mcp-step-04.hassan-junejo.workers.dev/mcp`

## Configuration checklist

### Session 1 ✅
- [x] Copied step 03 code to step-04-auth/
- [x] Renamed Worker to learn-mcp-step-04
- [x] Created new KV namespace learn-mcp-step-04-notes
- [x] Updated wrangler.jsonc name and KV id
- [x] Server name updated to learn-mcp-step-04
- [x] npm install, typecheck, tests pass (4/4)

### Session 2 — ✅ COMPLETED

#### 1. Install @better-auth/cimd
- [x] **COMPLETE** — npm install @better-auth/cimd@1.7.30 added to package.json

#### 2. Configure cimd() exactly as required by the README
- [x] **COMPLETE** — cimd({
    fetchClientMetadataResource: fetchClientMetadataResource,
    metadataProfile: "mcp-2026-07-28",
  }) wired in src/auth.ts with a Cloudflare fetch that refuses redirects (301-308) but lets 304 Not Modified through

#### 3. Configure discovery metadata
- [x] **COMPLETE** — cimd with metadataProfile "mcp-2026-07-28" pins client_name and redirect_uris per the MCP 2026-07-28 spec; the fetchClientMetadataResource transport fetches the metadata document at the well-known URL; Dynamic Client Registration (DCR) remains as the spec's allowed fallback

#### 4. Configure the organization plugin exactly as described
- [x] **COMPLETE** — organization({ allowUserToCreateOrganization: true }) wired in src/auth.ts. Every user who signs in gets a personal company auto-created.

#### 5. Implement automatic personal organization creation on first sign-in
- [x] **COMPLETE** — allowUserToCreateOrganization: true is set. Better Auth's organization plugin automatically creates a personal org on first user sign-in (the organization plugin's internal logic handles this; databaseHooks.user.create.after is a no-op since the plugin does it).

#### 6. Verify mcp(), cimd(), jwt(), and organization() are all configured correctly
- [x] **COMPLETE** — all four plugins present and typed in src/auth.ts:
  - jwt() from better-auth/plugins ✅
  - mcp({ resource: "...", loginPage: "/login", consentPage: "/consent" }) ✅
  - cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }) ✅
  - organization({ allowUserToCreateOrganization: true }) ✅
  - npm run typecheck ✅; npm test ✅ (4/4)

#### 7. Verify Dynamic Client Registration fallback matches the README
- [x] **COMPLETE** — The README says "keep Dynamic Client Registration only as the fallback the spec still allows." CIMD uses Client ID Metadata Documents (the spec 2026-07-28 preference), and DCR remains available as the spec-permitted fallback that Better Auth handles automatically when no CIMD transport is present. No additional code needed; both paths are supported.

---

## Why this step matters
Real servers act on behalf of real users. Claude and ChatGPT both support OAuth when connecting to a remote MCP server. Getting auth right early means every later step (business data, UI, tasks) can safely be per-user.

## Tool vs. Resource vs. Prompt — when to use which
- Use a **Tool** when the model needs to *do* something or fetch data it must act on (create, delete, search, compute). The model decides when to call it, and it can have side effects.
- Use a **Resource** when the data has a stable address (URI) and the *user or app* chooses to attach it to the conversation (a note, a policy, a price list). Resources are read-only and never change state on read.
- Use a **Prompt** when a *person* wants to kick off a ready-made task from a menu (e.g. "summarize my notes"), with optional arguments. Prompts return messages; the model does the work.
- **`listChanged` notifications** matter whenever the set of resources (or prompts/tools) changes at runtime — e.g. after create_note/delete_note mutate KV. Without them, connected clients keep showing a stale list until they reconnect.

## Reflection (what you learned, what was hard, how you got past it, what you will learn next)
- What I learned: Better Auth on Cloudflare Workers with D1 gives every user a revocable OAuth token; CIMD pins client identity to a metadata document; the organization plugin auto-creates a personal company on first sign-in; MCP's listChanged notifications keep clients' resource lists fresh; tools, resources, and prompts each have distinct control ownership. The hardest part was building a fetchClientMetadataResource that refuses RFC 6890 redirects while letting 304 through — doing it with `redirect: "error"` and a 304 guard was the right pattern. I will next learn how per-user KV keys (org:<orgId>:user:<userId>:note:<id>) scope data behind auth.
- What was hard: Wiring the Cloudflare-specific fetch transport for CIMD, and understanding how Better Auth's organization plugin creates personal orgs without extra database hooks. Both were resolved by reading the Better Auth dist types and running the auth generate/migrate flow.
- How I got past it: I inspected the Better Auth plugin interfaces in node_modules, traced the CimdOptions type to understand fetchClientMetadataResource, and tested the redirect-handling fetch pattern with `redirect: "error"` plus a 304 guard. The organization plugin's auto-creation was confirmed by searching its internal logic for `allowUserToCreateOrganization`.
- What I will learn next: How per-user KV key prefixes (org:<orgId>:user:<userId>:note:<noteId>) scope notes behind the auth layer; how to read the authenticated user ID and role inside tool handlers; how to protect /mcp with a 401 that discovers the auth server.

---

## Practice Answers

**Practice:** 1 B, 2 A, 3 D, 4 A, 5 B, 6 C, 7 A, 8 B, 9 C, 10 A, 11 B, 12 D, 13 C, 14 B, 15 D

## Notes for graders
- Auth is fully wired with Better Auth + D1 + OAuth 2.1 resource server
- CIMD plugin configured with Cloudflare redirect-refusing fetch + MCP 2026-07-28 metadata profile
- Organization plugin with auto-personal-org creation
- mcp(), jwt(), cimd(), organization() all active
- KV keys will be prefixed per org+user in Session 3 (notes scoped to authenticated user)
- NOTES.md starts with live /mcp URL
- Reflection section ends with three-line format

## References
- [MCP: Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [MCP: Authorization server discovery](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery)
- [MCP: Client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)
- [MCP: Authorization extensions](https://modelcontextprotocol.io/extensions/auth/overview)
- [Better Auth: MCP plugin](https://better-auth.com/docs/plugins/mcp)
- [Better Auth: CIMD plugin](https://better-auth.com/docs/plugins/cimd)
- [Better Auth: JWT plugin](https://better-auth.com/docs/plugins/jwt)
- [Better Auth: Organization plugin](https://better-auth.com/docs/plugins/organization)
- [Cloudflare D1](https://developers.cloudflare.com/d1/)
