/**
 * Restore-drill verification for Postgres: proves a restored archive holds real,
 * still-decryptable data.
 *
 * Replaces the MySQL version of this check. Run by
 * deploy/primecare-pg-restore-drill.sh against a scratch database restored from
 * the newest encrypted backup. Inputs are env-injected in memory by the drill
 * script — this file never reads .env or the vault:
 *
 *   DRILL_DATABASE_URL  postgres://… pointing at the scratch database
 *   LIVE_DATABASE_URL   postgres://… the production database, for comparison
 *   PII_ENCRYPTION_KEY  the live key, passed through the environment
 *
 * Exit 0 when the row counts match and sampled PII decrypts; 1 otherwise.
 * Never prints decrypted values — only counts.
 */

import { Pool } from "pg";

import { decryptPiiFields } from "../server/encryption";

const SAMPLE_ROWS = 25;
const PII_FIELDS = ["fullName", "contactNumber", "nik", "email"] as const;

/** Tables whose row counts must survive a restore. `rate_limit_hits` is excluded:
 *  it is a sliding-window scratch pad that changes between dump and restore. */
const COMPARED_TABLES = [
  "users",
  "clinic_profiles",
  "services",
  "media_assets",
  "appointment_requests",
  "whatsapp_follow_up_activities",
  "whatsapp_signature_templates",
  "queue_entries",
  "osd_settings",
  "audit_logs",
] as const;

async function countRows(pool: Pool, table: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `select count(*)::int as n from "${table}"`
  );
  return Number(rows[0]?.n ?? 0);
}

async function main(): Promise<void> {
  const drillUrl = process.env.DRILL_DATABASE_URL;
  const liveUrl = process.env.LIVE_DATABASE_URL;
  if (!drillUrl) throw new Error("DRILL_DATABASE_URL is not set");
  if (!liveUrl) throw new Error("LIVE_DATABASE_URL is not set");
  if (!process.env.PII_ENCRYPTION_KEY)
    throw new Error("PII_ENCRYPTION_KEY is not set");

  const drill = new Pool({ connectionString: drillUrl, max: 2 });
  const live = new Pool({ connectionString: liveUrl, max: 2 });
  let failures = 0;

  try {
    for (const table of COMPARED_TABLES) {
      const [restored, production] = await Promise.all([
        countRows(drill, table),
        countRows(live, table),
      ]);
      const ok = restored >= production;
      if (!ok) failures += 1;
      console.log(
        `${ok ? "ok  " : "FAIL"} ${table}: restored=${restored} production=${production}`
      );
    }

    const { rows } = await drill.query<Record<string, string | null>>(
      `select id, "fullName", "contactNumber", "nik", "email"
         from appointment_requests order by id desc limit $1`,
      [SAMPLE_ROWS]
    );

    if (rows.length === 0) {
      console.log("decrypt-check ok: no appointment rows in the archive");
    } else {
      let envelopes = 0;
      let decrypted = 0;
      let empty = 0;
      for (const row of rows) {
        const sample: Record<string, string | null | undefined> = {};
        for (const field of PII_FIELDS) sample[field] = row[field];
        const hasEnvelope = PII_FIELDS.some(value =>
          (row[value] ?? "").startsWith("v1:")
        );
        if (hasEnvelope) envelopes += 1;
        const plain = decryptPiiFields(sample) as Record<string, string | null>;
        for (const field of PII_FIELDS) {
          const cipher = row[field];
          if (!cipher) continue;
          const value = plain[field];
          if (typeof value === "string" && value.length > 0 && value !== cipher) {
            decrypted += 1;
          } else {
            empty += 1;
          }
        }
      }
      const ok = envelopes === 0 ? true : decrypted > 0 && empty === 0;
      if (!ok) failures += 1;
      console.log(
        `${ok ? "ok  " : "FAIL"} decrypt-check: rows=${rows.length} envelopes=${envelopes} decrypted=${decrypted} unreadable=${empty}`
      );
    }
  } finally {
    await drill.end();
    await live.end();
  }

  if (failures > 0) {
    console.error(`restore drill FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log("restore drill passed");
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
