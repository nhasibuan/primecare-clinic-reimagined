#!/usr/bin/env tsx
/**
 * Import the legacy MySQL export into Neon Postgres.
 *
 * Usage:
 *   tsx scripts/legacyImport.ts --dir ./legacy-export --dry-run
 *   tsx scripts/legacyImport.ts --dir ./legacy-export
 *   tsx scripts/legacyImport.ts --verify --dir ./legacy-export
 *
 * Expected files (JSON array per table, see docs/MIGRATION_MYSQL_TO_NEON.md):
 *   users.json, appointment_requests.json, queue_entries.json
 *
 * Guarantees:
 *   - Idempotent: ids are preserved and `ON CONFLICT (id) DO NOTHING` means a
 *     re-run never overwrites rows created after the cutover.
 *   - Lossless or loud: a row that cannot be transformed is reported and the
 *     final verification fails, instead of quietly dropping a patient.
 *   - Sequences are advanced past the imported max(id) so new inserts do not
 *     collide with historical ids.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { appointmentRequests, queueEntries, users } from "../drizzle/schema";
import { closeDb, getDb, requireDb } from "../server/db";
import { isPiiEncryptionEnabled } from "../server/encryption";
import {
  compareCounts,
  countExistingEnvelopes,
  transformAll,
  transformAppointment,
  transformQueueEntry,
  transformUser,
  type LegacyRow,
} from "../server/services/legacyImport";

type Args = { dir: string; dryRun: boolean; verify: boolean };

function parseArgs(argv: string[]): Args {
  const args: Args = { dir: "", dryRun: false, verify: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue; // pnpm forwards the separator literally
    if (arg === "--dir") args.dir = argv[++i] ?? "";
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--verify") args.verify = true;
    else if (arg.startsWith("--dir=")) args.dir = arg.slice("--dir=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.dir) throw new Error("--dir <legacy-export directory> is required");
  return args;
}

function readTable(dir: string, name: string): LegacyRow[] {
  const text = readFileSync(join(dir, `${name}.json`), "utf8");
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error(`${name}.json is not an array`);
  return parsed as LegacyRow[];
}

const TABLES = [
  { json: "users", table: users, seq: "users" },
  {
    json: "appointment_requests",
    table: appointmentRequests,
    seq: "appointment_requests",
  },
  { json: "queue_entries", table: queueEntries, seq: "queue_entries" },
] as const;

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const sourceUsers = readTable(args.dir, "users");
  const sourceAppointments = readTable(args.dir, "appointment_requests");
  const sourceQueue = readTable(args.dir, "queue_entries");

  const usersT = transformAll(sourceUsers, transformUser);
  const appointmentsT = transformAll(sourceAppointments, transformAppointment);
  const queueT = transformAll(sourceQueue, transformQueueEntry);

  const rejects = [
    ...usersT.rejected.map(r => ({ table: "users", ...r })),
    ...appointmentsT.rejected.map(r => ({ table: "appointments", ...r })),
    ...queueT.rejected.map(r => ({ table: "queue_entries", ...r })),
  ];

  const preservedEnvelopes = {
    appointment_requests: countExistingEnvelopes(sourceAppointments, [
      "fullName",
      "contactNumber",
      "note",
      "nik",
      "tempatLahir",
      "tanggalLahir",
      "alamatLengkap",
      "email",
    ]),
    queue_entries: countExistingEnvelopes(sourceQueue, ["patientName"]),
  };

  console.log(
    JSON.stringify(
      {
        source: {
          users: sourceUsers.length,
          appointment_requests: sourceAppointments.length,
          queue_entries: sourceQueue.length,
        },
        transformable: {
          users: usersT.values.length,
          appointment_requests: appointmentsT.values.length,
          queue_entries: queueT.values.length,
        },
        preservedEnvelopes,
        rejected: rejects.length,
      },
      null,
      2
    )
  );
  for (const r of rejects.slice(0, 20)) {
    console.error(`  reject ${r.table} id=${r.id ?? "?"}: ${r.reason}`);
  }
  if (rejects.length > 20) {
    console.error(`  …and ${rejects.length - 20} more rejects`);
  }

  if (args.dryRun) {
    console.log("Dry run: nothing written.");
    return;
  }

  if (!isPiiEncryptionEnabled()) {
    throw new Error(
      "PII_ENCRYPTION_KEY/PII_ENCRYPTION_KEYS is not set: refusing to write patient data to Postgres without field-level encryption."
    );
  }

  const db = requireDb(await getDb());

  await db.transaction(async tx => {
    if (usersT.values.length)
      await tx.insert(users).values(usersT.values).onConflictDoNothing();
    if (appointmentsT.values.length)
      await tx
        .insert(appointmentRequests)
        .values(appointmentsT.values)
        .onConflictDoNothing();
    if (queueT.values.length)
      await tx.insert(queueEntries).values(queueT.values).onConflictDoNothing();

    for (const { seq } of TABLES) {
      // Identifiers are from the fixed TABLES list above — never user input.
      await tx.execute(
        sql.raw(
          `SELECT setval(pg_get_serial_sequence('${seq}', 'id'), ` +
            `GREATEST(COALESCE((SELECT MAX(id) FROM ${seq}), 1), 1), true)`
        )
      );
    }
  });

  const actual: Record<string, number> = {};
  for (const { json, table } of TABLES) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(table);
    actual[json] = row?.count ?? 0;
  }

  console.log("Target row counts:", actual);

  if (args.verify) {
    const problems = compareCounts(
      {
        users: sourceUsers.length,
        appointment_requests: sourceAppointments.length,
        queue_entries: sourceQueue.length,
      },
      actual
    );
    if (problems.length > 0) {
      console.error("Verification FAILED:");
      for (const p of problems) console.error(`  - ${p}`);
      process.exitCode = 1;
    } else {
      console.log("Verification passed: source and target row counts match.");
    }
  }

  await closeDb();
}

main().catch(async error => {
  const cause = (error as { cause?: { message?: string; detail?: string } })
    .cause;
  console.error(
    "Import failed:",
    error instanceof Error ? error.message.split("\n")[0] : error
  );
  if (cause?.message) console.error("Cause:", cause.message);
  if (cause?.detail) console.error("Detail:", cause.detail);
  await closeDb().catch(() => {});
  process.exit(1);
});
