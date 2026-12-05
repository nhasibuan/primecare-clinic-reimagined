/**
 * Postgres-backed rate limiter for serverless deployments.
 *
 * The VM has Redis on loopback (3 ms); a serverless function has no loopback
 * and cannot own a Redis instance, so the appointment endpoint's limiter would
 * fall back to per-instance memory — three submissions per process, which is
 * effectively no limit once the platform runs several instances.
 *
 * This implementation keeps the counter in the database the app already uses,
 * so every instance shares one window. It is deliberately a *fixed* window
 * (one row per key per window, bumped with an atomic upsert): one round trip,
 * no read-modify-write race, and a table small enough to prune cheaply. The
 * trade-off is the classic boundary burst — up to 2× the limit across a window
 * edge — which is acceptable for a form that also has a CAPTCHA and a honeypot
 * in front of it, and is documented rather than hidden.
 *
 * Fail open with a log: if the database is unreachable the database-backed
 * limiter cannot count anything, and the write path it protects is failing
 * anyway.
 */

import { sql, type SQL } from "drizzle-orm";

import type {
  RateLimiter,
  RateLimiterConfig,
  RateLimitResult,
} from "./rateLimiter";

export type SqlExecutor = (
  query: SQL
) => Promise<{ rows: Array<Record<string, unknown>> }>;

/**
 * How often to drop expired rows. The table only holds one row per key per
 * window, so pruning 1 attempt in 200 keeps it flat without a cron job.
 */
const PRUNE_EVERY = 200;

export class PostgresRateLimiter implements RateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly namespace: string;
  private readonly exec: SqlExecutor;
  private attempts = 0;
  private seenKeys = new Set<string>();

  constructor(
    exec: SqlExecutor,
    config: RateLimiterConfig,
    namespace: string
  ) {
    if (config.maxRequests <= 0) throw new Error("maxRequests must be > 0");
    if (config.windowMs <= 0) throw new Error("windowMs must be > 0");
    this.exec = exec;
    this.maxRequests = config.maxRequests;
    this.windowMs = config.windowMs;
    this.namespace = namespace;
  }

  async attempt(key: string, now: number = Date.now()): Promise<RateLimitResult> {
    const bucketKey = (key || "unknown").slice(0, 200);
    const windowStart = Math.floor(now / this.windowMs) * this.windowMs;

    let count: number;
    try {
      const { rows } = await this.exec(
        sql`
          insert into rate_limit_hits ("namespace", "bucketKey", "windowStart", "count")
          values (${this.namespace}, ${bucketKey}, ${windowStart}, 1)
          on conflict ("namespace", "bucketKey", "windowStart")
          do update set "count" = rate_limit_hits."count" + 1
          returning "count"
        `
      );
      count = Number(rows[0]?.count ?? 1);
    } catch (error) {
      // The write path this protects is down too; do not turn a database
      // outage into a second, louder failure.
      console.warn(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: "warn",
          component: "rateLimiter",
          message: `Postgres limiter unavailable, allowing request (limiter=${this.namespace}).`,
          error: error instanceof Error ? error.message : "Unknown",
        })
      );
      return { allowed: true, retryAfterMs: 0 };
    }

    this.seenKeys.add(bucketKey);
    this.attempts += 1;
    if (this.attempts % PRUNE_EVERY === 0) void this.prune(now);

    if (count > this.maxRequests) {
      return { allowed: false, retryAfterMs: windowStart + this.windowMs - now };
    }
    return { allowed: true, retryAfterMs: 0 };
  }

  reset(): void {
    this.seenKeys.clear();
    void this.exec(
      sql`delete from rate_limit_hits where "namespace" = ${this.namespace}`
    ).catch(() => {
      /* best effort — see the interface contract */
    });
  }

  get activeKeyCount(): number {
    return this.seenKeys.size;
  }

  private async prune(now: number): Promise<void> {
    const cutoff = now - this.windowMs * 5;
    try {
      await this.exec(
        sql`delete from rate_limit_hits where "windowStart" < ${cutoff}`
      );
    } catch {
      /* best effort */
    }
  }
}
