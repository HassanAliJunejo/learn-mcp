import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { jwt } from "better-auth/plugins";
import { organization } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import * as authSchema from "./db/auth-schema";
import { organization as orgTable, member } from "./db/auth-schema";

// Cloudflare fetch that refuses redirects but lets 304 through
// Exported so tests can stub global fetch against the production implementation
export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit & { redirect?: RequestRedirect }
): Promise<Response> {
  const res = await fetch(input, {
    ...init,
    redirect: "error" as const, // 301/302/303/307/308 → throw; 304 → pass
  });
  // 304 Not Modified passes through
  if (res.status === 304) {
    return res;
  }
  // Refuse redirects
  if (res.status >= 301 && res.status <= 308) {
    throw new Error(`Redirect not allowed: ${res.status}`);
  }
  return res;
}

// Helper to create a drizzle instance from the D1 database
function getDrizzle(db: D1Database) {
  return drizzle(db);
}

export function createAuth(d1: D1Database, env: { BETTER_AUTH_SECRET: string; BETTER_AUTH_URL: string }) {
  const db = getDrizzle(d1);

  return betterAuth({
    database: drizzleAdapter(db, { provider: "sqlite", schema: authSchema }),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    emailAndPassword: { enabled: true },
    plugins: [
      // JWT plugin (signs the access token)
      jwt(),

      // MCP plugin (OAuth server; resource URL that Claude/ChatGPT advertise)
      mcp({
        resource: `${env.BETTER_AUTH_URL}/mcp`,
        loginPage: "/login",
        consentPage: "/consent",
      }),

      // CIMD plugin (Client ID Metadata Documents)
      // The spec 2026-07-28 pins CIMD draft-00; use the MCP metadata profile
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),

      // Organization plugin (companies, members, roles)
      // Every user gets their own company on first sign-in, creator role = admin per user request
      organization({
        allowUserToCreateOrganization: true,
        creatorRole: "admin",
      }),
    ],
    // Personal company creation on first sign-up.
    // Better Auth's organization plugin does not auto-create a personal org,
    // so this hook creates one company for the new user and makes them admin.
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const existingMemberships = await db
              .select({ id: member.id })
              .from(member)
              .where(eq(member.userId, user.id))
              .limit(1);

            if (existingMemberships.length > 0) {
              return;
            }

            const now = new Date();
            const [newOrg] = await db.insert(orgTable).values({
              id: `org_${user.id}`,
              name: `${user.name}'s Organization`,
              slug: `org-${user.id}`,
              createdAt: now,
            }).returning();

            await db.insert(member).values({
              id: `mem_${user.id}`,
              organizationId: newOrg.id,
              userId: user.id,
              role: "admin",
              createdAt: now,
            });
          },
        },
      },
    },
  });
}
