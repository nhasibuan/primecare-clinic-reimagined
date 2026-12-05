/**
 * P1 failover-safety check — runs against the live database.
 *
 * Proves the two properties the Vercel backup depends on:
 *   1. a retried submission is stored once (unique idempotency key), and
 *   2. the shared limiter really is shared (counts live in Postgres, not in
 *      one process's memory).
 *
 * Creates no lasting data: every row it writes is deleted before it exits.
 * Usage: npx tsx scripts/verifyFailoverSafety.ts
 */

import "dotenv/config";
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import { getDb, requireDb } from "../server/db";
import { createAppointmentRequest } from "../server/repositories/appointmentRepository";
import { PostgresRateLimiter } from "../server/postgresRateLimiter";

const IP = "203.0.113.77"; // TEST-NET-3, never a real client

async function main() {
  const key = randomUUID();
  const submission = {
    fullName: "QA Verifikasi",
    contactNumber: "0800000000",
    service: "Poli Umum",
    preferredDate: "2026-12-08",
    preferredTime: "9:30 AM",
    note: "verifikasi gagal-over (hapus otomatis)",
    idempotencyKey: key,
  };

  const first = await createAppointmentRequest(submission);
  const retry = await createAppointmentRequest(submission);

  const db = requireDb(await getDb());
  const counted = await db.execute(
    sql`select count(*)::int as n from appointment_requests where "idempotencyKey" = ${key}`
  );
  const rows = Array.isArray(counted) ? counted : (counted as { rows: unknown[] }).rows;
  const storedRows = Number((rows as Array<{ n: number }>)[0]?.n ?? 0);

  const exec = async (query: Parameters<typeof db.execute>[0]) => {
    const result = await db.execute(query);
    const r = Array.isArray(result)
      ? (result as Array<Record<string, unknown>>)
      : ((result as { rows?: Array<Record<string, unknown>> }).rows ?? []);
    return { rows: r };
  };

  const limiter = new PostgresRateLimiter(
    exec,
    { maxRequests: 3, windowMs: 60_000 },
    "verify:p1"
  );
  const attempts = [];
  for (let i = 0; i < 4; i += 1) attempts.push(await limiter.attempt(IP));

  const shared = await db.execute(
    sql`select count(*)::int as n, max("count")::int as peak from rate_limit_hits where "namespace" = 'verify:p1'`
  );
  const sharedRows = (Array.isArray(shared) ? shared : (shared as { rows: unknown[] }).rows) as Array<{
    n: number;
    peak: number;
  }>;

  // Cleanup — nothing of this script survives.
  await db.execute(sql`delete from appointment_requests where "idempotencyKey" = ${key}`);
  await db.execute(sql`delete from rate_limit_hits where "namespace" = 'verify:p1'`);

  console.log(
    JSON.stringify(
      {
        idempotency: {
          firstCreated: first.created,
          retryCreated: retry.created,
          sameId: first.id === retry.id,
          requestId: first.id,
          rowsStored: storedRows,
        },
        sharedLimiter: {
          allowed: attempts.map(a => a.allowed),
          rows: Number(sharedRows[0]?.n ?? 0),
          peakCount: Number(sharedRows[0]?.peak ?? 0),
        },
        cleanedUp: true,
      },
      null,
      2
    )
  );
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
