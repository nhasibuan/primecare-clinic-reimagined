import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../drizzle/schema";

/**
 * Neon Postgres connection.
 *
 * The app is a long-running Node/Express process, so `node-postgres` with a
 * shared Pool is the right driver (not the HTTP serverless driver). Application
 * traffic uses the pooled `DATABASE_URL` (PgBouncer in transaction mode);
 * schema migrations use the direct `DATABASE_URL_UNPOOLED` (see drizzle.config.ts).
 */
let _db: NodePgDatabase<typeof schema> | null = null;
let _pool: Pool | null = null;
let _lastConnectionAttempt = 0;
const RECONNECT_INTERVAL_MS = 30_000;

function logDb(
  level: "info" | "warn" | "error",
  message: string,
  meta?: Record<string, unknown>
) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    component: "database",
    message,
    ...meta,
  };
  if (level === "error") console.error(JSON.stringify(entry));
  else if (level === "warn") console.warn(JSON.stringify(entry));
  else console.log(JSON.stringify(entry));
}

function createPool(connectionString: string): Pool {
  const pool = new Pool({
    connectionString,
    // Modest pool: Neon's pooled endpoint multiplexes these onto PgBouncer.
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // Without a listener, an idle-client error would crash the process.
  pool.on("error", error => {
    logDb("error", "Idle Postgres client error", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  return pool;
}

export async function getDb() {
  if (_db) return _db;

  if (!process.env.DATABASE_URL) {
    logDb("error", "DATABASE_URL is not configured");
    return null;
  }

  const now = Date.now();
  if (now - _lastConnectionAttempt < RECONNECT_INTERVAL_MS) {
    logDb("warn", "Reconnection throttled", {
      elapsed: now - _lastConnectionAttempt,
    });
    return null;
  }
  _lastConnectionAttempt = now;

  try {
    _pool = createPool(process.env.DATABASE_URL);
    _db = drizzle(_pool, { schema });
    logDb("info", "Database connection established");
  } catch (error) {
    _db = null;
    _pool = null;
    logDb("error", "Failed to create database connection", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return _db;
}

export async function getDbOrFail() {
  const db = await getDb();
  if (!db) {
    throw new Error(
      "Database is temporarily unavailable. Check DATABASE_URL and ensure the database server is running."
    );
  }
  return db;
}

export function requireDb(db: Awaited<ReturnType<typeof getDb>>) {
  if (!db)
    throw new Error(
      "Database is temporarily unavailable. Check DATABASE_URL and ensure the database server is running."
    );
  return db;
}

/** Closes the shared pool (used by scripts and tests). */
export async function closeDb() {
  if (_pool) await _pool.end();
  _pool = null;
  _db = null;
}

// Re-exports to maintain backwards compatibility
export * from "./repositories/userRepository";
export * from "./repositories/clinicRepository";
export * from "./repositories/appointmentRepository";
export * from "./repositories/queueRepository";
export * from "./services/clinicValidation";