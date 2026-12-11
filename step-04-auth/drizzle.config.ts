import { defineConfig } from "drizzle-kit";
export default defineConfig({
  schema: "./src/db/auth-schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: { url: ":memory:" },
});
