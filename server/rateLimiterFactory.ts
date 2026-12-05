/**
 * Rate limiter composition root.
 *
 * Selects the implementation once per process:
 *   - REDIS_URL set   → RedisRateLimiter (shared sliding-window state across instances)
 *   - REDIS_URL unset → InMemoryRateLimiter (single-process default)
 *
 * Returns a synchronous delegating wrapper so call sites and tests keep a
 * stable, immediately-usable `RateLimiter`. The wrapper starts on the
 * in-memory implementation and upgrades to the Redis-backed one once the
 * client connects — a request or two during startup may be counted by the
 * temporary in-memory limiter, which is harmless.
 *
 * The in-memory limiter is not discarded on upgrade: it is handed to the Redis
 * limiter as its `fallback`, so a Redis outage degrades to fail-over (each
 * instance keeps enforcing its own quota) instead of fail-open, which would
 * silently remove the only protection in front of the public write endpoints.
 */

import { ENV } from "./_core/env";
import type { RedisLike } from "./redisRateLimiter";
import type { SqlExecutor } from "./postgresRateLimiter";
import { notifyLimiterDegraded } from "./rateLimiterAlerts";
import {
  recordLimiterDegradation,
  registerLimiter,
  setLimiterBackend,
} from "./rateLimiterMetrics";
import {
  InMemoryRateLimiter,
  type RateLimiter,
  type RateLimiterConfig,
  type RateLimitResult,
} from "./rateLimiter";

class DelegatingRateLimiter implements RateLimiter {
  private inner: RateLimiter;

  constructor(fallback: RateLimiter) {
    this.inner = fallback;
  }

  /** Swaps the delegate once the real implementation is ready. */
  upgradeTo(limiter: RateLimiter): void {
    this.inner = limiter;
  }

  attempt(key: string, now?: number): Promise<RateLimitResult> {
    return this.inner.attempt(key, now);
  }

  reset(): void {
    this.inner.reset();
  }

  get activeKeyCount(): number {
    return this.inner.activeKeyCount;
  }
}

export function createRateLimiter(
  config: RateLimiterConfig,
  name: string
): RateLimiter {
  registerLimiter(name);
  // Kept for the lifetime of the process: it is both the startup delegate and
  // the fail-over target whenever Redis is unusable.
  const localLimiter = new InMemoryRateLimiter(config);
  const wrapper = new DelegatingRateLimiter(localLimiter);

  if (!ENV.redisUrl) {
    // Serverless: no loopback Redis, and per-instance memory means the limit
    // is effectively multiplied by the number of warm instances. Share the
    // counter through the database the app already talks to.
    if (process.env.VERCEL) {
      void (async () => {
        try {
          const [{ PostgresRateLimiter }, { getDb, requireDb }] =
            await Promise.all([
              import("./postgresRateLimiter"),
              import("./db"),
            ]);
          const exec: SqlExecutor = async query => {
            const db = requireDb(await getDb());
            const result = await db.execute(query);
            const rows = Array.isArray(result)
              ? (result as Array<Record<string, unknown>>)
              : ((result as { rows?: Array<Record<string, unknown>> }).rows ?? []);
            return { rows };
          };
          wrapper.upgradeTo(new PostgresRateLimiter(exec, config, name));
          setLimiterBackend(name, "postgres");
          console.log(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: "info",
              component: "rateLimiter",
              message: `Shared rate limiting enabled via Postgres (limiter=${name}).`,
            })
          );
        } catch (error) {
          // Keep the in-memory limiter rather than fail open silently.
          recordLimiterDegradation(name);
          console.warn(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: "warn",
              component: "rateLimiter",
              message: `Postgres limiter could not be initialised; keeping in-memory rate limiting (limiter=${name}).`,
              error: error instanceof Error ? error.message : "Unknown",
            })
          );
        }
      })();
      return wrapper;
    }
    return wrapper;
  }

  void (async () => {
    try {
      const [{ default: Redis }, { RedisRateLimiter }] = await Promise.all([
        import("ioredis"),
        import("./redisRateLimiter"),
      ]);
      const client = new Redis(ENV.redisUrl, {
        maxRetriesPerRequest: 1,
        commandTimeout: 500,
      });
      // The limiter logs command failures itself (cooldown-throttled); this
      // handler only prevents an unhandled Redis 'error' event from crashing
      // the process during reconnects.
      client.on("error", () => {});
      // ioredis's overloaded zrange signatures don't fit the structural
      // RedisLike contract at the type level; at runtime the commands used
      // here (zadd/zcard/zrange WITHSCORES/pexpire) match exactly.
      wrapper.upgradeTo(
        new RedisRateLimiter(client as unknown as RedisLike, config, {
          namespace: name,
          // Fail-over, not fail-open: while Redis is unusable each instance
          // keeps enforcing the same quota locally, so stalling Redis is not
          // a way to disable rate limiting (see redisRateLimiter.ts header).
          // `failOpen` is deliberately not passed: with a fallback it is
          // ignored, and leaving the true default in the call site invites a
          // future edit that drops the fallback and silently opens the gate.
          fallback: localLimiter,
          // Observer: every fail-open/fail-closed event is counted in the
          // metrics registry (the log line stays cooldown-throttled) and
          // drives the edge-triggered ops email (rateLimiterAlerts dedups
          // the per-event stream into episodes).
          onDegraded: () => {
            recordLimiterDegradation(name);
            notifyLimiterDegraded(name);
          },
        })
      );
      setLimiterBackend(name, "redis");
      console.log(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: "info",
          component: "rateLimiter",
          message: `Distributed rate limiting enabled via REDIS_URL (limiter=${name}).`,
        })
      );
    } catch (error) {
      // REDIS_URL is set but Redis never became usable: the limiter keeps
      // running on the in-memory implementation, flagged as degraded — and
      // this is the one boot-time condition worth waking someone up for.
      recordLimiterDegradation(name);
      notifyLimiterDegraded(name);
      console.warn(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: "warn",
          component: "rateLimiter",
          message: `REDIS_URL is set but the Redis limiter could not be initialised; keeping in-memory rate limiting (limiter=${name}).`,
          error: error instanceof Error ? error.message : "Unknown",
        })
      );
    }
  })();

  return wrapper;
}
