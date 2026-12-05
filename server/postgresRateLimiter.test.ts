import { describe, expect, it } from "vitest";

import { PostgresRateLimiter } from "./postgresRateLimiter";

/** In-memory stand-in for the upsert, keyed like the real composite key. */
function fakeExecutor(options: { fail?: boolean } = {}) {
  const store = new Map<string, number>();
  const pruned: number[] = [];
  const exec = async (query: { queryChunks?: unknown[] }) => {
    if (options.fail) throw new Error("connection refused");
    const text = JSON.stringify(query);
    if (text.includes("delete")) {
      // prune / reset — record and let the caller keep its own state
      pruned.push(1);
      return { rows: [] };
    }
    const key = (query as unknown as { params?: unknown[] }).params;
    const id = String(Array.isArray(key) ? key.slice(0, 3).join("|") : "k");
    const next = (store.get(id) ?? 0) + 1;
    store.set(id, next);
    return { rows: [{ count: next }] };
  };
  return { exec, pruned, store };
}

const config = { maxRequests: 3, windowMs: 60_000 };

describe("PostgresRateLimiter", () => {
  it("allows the first three attempts and blocks the fourth", async () => {
    const { exec } = fakeExecutor();
    const limiter = new PostgresRateLimiter(exec, config, "appointments:create");

    const results = [];
    for (let i = 0; i < 4; i += 1) {
      results.push(await limiter.attempt("203.0.113.9", 1_000_000));
    }

    expect(results.map(r => r.allowed)).toEqual([true, true, true, false]);
    // Retry lands when the fixed window rolls over.
    expect(results[3].retryAfterMs).toBe(20_000);
  });

  it("shares one window across instances", async () => {
    const { exec } = fakeExecutor();
    const a = new PostgresRateLimiter(exec, config, "appointments:create");
    const b = new PostgresRateLimiter(exec, config, "appointments:create");

    await a.attempt("203.0.113.9", 1_000_000);
    await a.attempt("203.0.113.9", 1_000_000);
    await b.attempt("203.0.113.9", 1_000_000);
    const fourth = await b.attempt("203.0.113.9", 1_000_000);

    expect(fourth.allowed).toBe(false);
  });

  it("fails open when the database is unreachable", async () => {
    const { exec } = fakeExecutor({ fail: true });
    const limiter = new PostgresRateLimiter(exec, config, "appointments:create");
    await expect(limiter.attempt("203.0.113.9")).resolves.toEqual({
      allowed: true,
      retryAfterMs: 0,
    });
  });

  it("rejects an unusable configuration", () => {
    const { exec } = fakeExecutor();
    expect(() => new PostgresRateLimiter(exec, { maxRequests: 0, windowMs: 1000 }, "x")).toThrow();
    expect(() => new PostgresRateLimiter(exec, { maxRequests: 1, windowMs: 0 }, "x")).toThrow();
  });
});
