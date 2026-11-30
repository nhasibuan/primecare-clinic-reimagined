import { defineConfig } from "drizzle-kit";

// Migrations and dumps must use the direct (non-pooled) connection: PgBouncer
// in transaction mode cannot hold the session state DDL migrations rely on.
const connectionString =
  process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL_UNPOOLED (or DATABASE_URL) is required to run drizzle commands"
  );
}

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: connectionString,
  },
});
