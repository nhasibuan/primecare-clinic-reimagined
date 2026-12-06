/**
 * One-off: how long has the Neon compute actually been up?
 *
 * `pg_postmaster_start_time()` is the truth here. The endpoint's `started_at`
 * in the API is about the compute slot, not the running Postgres process, and
 * `suspend_timeout_seconds: 0` is ambiguous (it reads as "never", but the Free
 * plan refuses to change the interval, which suggests it is a plan default).
 *
 * Usage: npx tsx scripts/neonUptime.ts
 */
import "dotenv/config";
import { sql } from "drizzle-orm";

import { getDb, requireDb } from "../server/db";

async function main() {
  const db = requireDb(await getDb());
  const result: unknown = await db.execute(sql`
    select
      now()                                        as now,
      pg_postmaster_start_time()                   as boot,
      (now() - pg_postmaster_start_time())         as uptime,
      current_setting('server_version')            as pg
  `);
  const rows = (Array.isArray(result)
    ? result
    : (result as { rows?: unknown[] }).rows ?? []) as Array<Record<string, string>>;
  const { now, boot, uptime, pg } = rows[0] ?? {};
  console.log(JSON.stringify({ now, postmaster_boot: boot, uptime, pg }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
