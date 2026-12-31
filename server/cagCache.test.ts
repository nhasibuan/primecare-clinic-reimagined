import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ANSWER_RETRY_TTL_S,
  ANSWER_TTL_S,
  ASK_STREAM_MAXLEN,
  PACK_TTL_S,
  __resetCagCacheForTests,
  __setCagRedisForTests,
  answerKey,
  askStreamKey,
  bumpPackVersion,
  getCachedAnswer,
  packKey,
  packVersionKey,
  readPackVersion,
  readThroughKnowledgePack,
  recordAsk,
  setCachedAnswer,
  type CagRedisLike,
} from "./cagCache";

/** Minimal in-memory stand-in for the structural ioredis subset we use. */
class FakeRedis implements CagRedisLike {
  readonly store = new Map<string, string>();
  readonly setCalls: Array<{ key: string; value: string; ttl: number }> = [];
  readonly xaddCalls: Array<{ key: string; args: string[] }> = [];
  /** How many upcoming commands should throw. */
  failures = 0;
  /** Every command attempt (used to prove the circuit breaker stops calling). */
  attempts = 0;

  private maybeFail(): void {
    this.attempts += 1;
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("redis down");
    }
  }

  async get(key: string): Promise<string | null> {
    this.maybeFail();
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string, _mode: "EX", ttl: number): Promise<unknown> {
    this.maybeFail();
    this.store.set(key, value);
    this.setCalls.push({ key, value, ttl });
    return "OK";
  }

  async incrby(key: string, increment: number): Promise<number> {
    this.maybeFail();
    const next = Number(this.store.get(key) ?? "0") + increment;
    this.store.set(key, String(next));
    return next;
  }

  async xadd(key: string, ...args: string[]): Promise<string> {
    this.maybeFail();
    this.xaddCalls.push({ key, args });
    return "1-0";
  }
}

let redis: FakeRedis;

beforeEach(() => {
  __resetCagCacheForTests();
  redis = new FakeRedis();
  __setCagRedisForTests(redis);
});

describe("cache keys", () => {
  it("follows the <app>:<entity>:<id> convention", () => {
    expect(answerKey(1, "2026-12-02", "Gigi buka hari Sabtu?")).toMatch(
      /^primecare:cag:ans:1:2026-12-02:[0-9a-f]{40}$/
    );
    expect(packKey(3, "2026-12-02")).toBe("primecare:cag:pack:3:2026-12-02");
    expect(packVersionKey()).toBe("primecare:cag:pack:ver");
    expect(askStreamKey()).toBe("primecare:cag:ask");
  });

  it("normalises case and whitespace so the same answer shares a slot", () => {
    const a = answerKey(1, "2026-12-02", "Poli Gigi tutup hari Sabtu.");
    const b = answerKey(1, "2026-12-02", "  poli gigi   TUTUP hari sabtu.  ");
    expect(a).toBe(b);
  });

  it("changes key when the pack epoch or the WITA date changes", () => {
    const base = answerKey(1, "2026-12-02", "Poli Gigi tutup hari Sabtu.");
    expect(answerKey(2, "2026-12-02", "Poli Gigi tutup hari Sabtu.")).not.toBe(base);
    expect(answerKey(1, "2026-12-03", "Poli Gigi tutup hari Sabtu.")).not.toBe(base);
  });
});

describe("answers", () => {
  it("round-trips a deterministic answer with the 6-hour TTL", async () => {
    const key = answerKey(1, "2026-12-02", "Gigi buka hari Sabtu?");
    await setCachedAnswer(key, { answer: "Poli Gigi buka hari Sabtu pukul 16.30–21.00 WITA.", intent: "poli_status" });

    expect(redis.setCalls).toEqual([
      { key, value: expect.any(String), ttl: ANSWER_TTL_S },
    ]);
    await expect(getCachedAnswer(key)).resolves.toEqual({
      answer: "Poli Gigi buka hari Sabtu pukul 16.30–21.00 WITA.",
      intent: "poli_status",
    });
  });

  it("uses the short retry TTL for a fallback answer", async () => {
    const key = answerKey(1, "2026-12-02", "Gigi buka hari Sabtu?");
    await setCachedAnswer(
      key,
      { answer: "Poli Gigi tutup hari Sabtu.", intent: "poli_status", llm: "error:timeout", model: null },
      ANSWER_RETRY_TTL_S
    );
    expect(redis.setCalls[0]).toMatchObject({ ttl: 60 });
    await expect(getCachedAnswer(key)).resolves.toMatchObject({ llm: "error:timeout", model: null });
  });

  it("misses on malformed or foreign payloads instead of throwing", async () => {
    const key = answerKey(1, "2026-12-02", "x");
    redis.store.set(key, "{not json");
    await expect(getCachedAnswer(key)).resolves.toBeNull();

    redis.store.set(key, JSON.stringify({ answer: 1, intent: null }));
    await expect(getCachedAnswer(key)).resolves.toBeNull();
  });
});

describe("knowledge pack", () => {
  it("builds once, caches under the epoch/day key with a 5-minute TTL, then serves the cache", async () => {
    const build = vi.fn(() => "PACK-TEXT");
    await expect(readThroughKnowledgePack(2, "2026-12-02", build)).resolves.toBe("PACK-TEXT");
    expect(build).toHaveBeenCalledTimes(1);
    expect(redis.setCalls).toEqual([
      { key: "primecare:cag:pack:2:2026-12-02", value: "PACK-TEXT", ttl: PACK_TTL_S },
    ]);

    const secondBuild = vi.fn(() => "REBUILT");
    await expect(readThroughKnowledgePack(2, "2026-12-02", secondBuild)).resolves.toBe("PACK-TEXT");
    expect(secondBuild).not.toHaveBeenCalled();
  });

  it("still returns a freshly built pack when Redis is off", async () => {
    __setCagRedisForTests(null);
    const build = vi.fn(() => "PACK-TEXT");
    await expect(readThroughKnowledgePack(1, "2026-12-02", build)).resolves.toBe("PACK-TEXT");
    expect(build).toHaveBeenCalledTimes(1);
  });
});

describe("pack epoch", () => {
  it("starts at 0 and increments after a schedule edit", async () => {
    await expect(readPackVersion()).resolves.toBe(0);
    await bumpPackVersion();
    await expect(readPackVersion()).resolves.toBe(1);
  });

  it("treats garbage in the version key as a cold start", async () => {
    redis.store.set(packVersionKey(), "not-a-number");
    await expect(readPackVersion()).resolves.toBe(0);
  });
});

describe("ask log", () => {
  it("appends a bounded stream entry with the SIPOLI ask_log fields", async () => {
    await recordAsk({
      day: "2026-12-02",
      intent: "poli_status",
      cached: false,
      llm: "none",
      latencyMs: 12,
    });

    expect(redis.xaddCalls).toEqual([
      {
        key: "primecare:cag:ask",
        args: [
          "MAXLEN",
          "~",
          String(ASK_STREAM_MAXLEN),
          "*",
          "day",
          "2026-12-02",
          "intent",
          "poli_status",
          "cached",
          "0",
          "llm",
          "none",
          "latency_ms",
          "12",
        ],
      },
    ]);
  });
});

describe("degradation", () => {
  it("fails open: a broken cache never breaks the caller", async () => {
    redis.failures = 1;
    await expect(getCachedAnswer("primecare:cag:ans:1:2026-12-02:deadbeef")).resolves.toBeNull();

    redis.failures = 1;
    await expect(
      setCachedAnswer("primecare:cag:ans:1:2026-12-02:deadbeef", { answer: "a", intent: "status" })
    ).resolves.toBeUndefined();

    redis.failures = 1;
    await expect(
      recordAsk({ day: "2026-12-02", intent: "status", cached: true, llm: "none", latencyMs: 3 })
    ).resolves.toBeUndefined();
  });

  it("opens the circuit after three consecutive failures and resumes reading afterwards", async () => {
    redis.failures = 3;
    for (let i = 0; i < 3; i += 1) {
      await getCachedAnswer("primecare:cag:ans:1:2026-12-02:x");
    }
    const attemptsWhileOpen = redis.attempts;

    // Redis is healthy again, but the breaker must keep the request path off it.
    await getCachedAnswer("primecare:cag:ans:1:2026-12-02:x");
    expect(redis.attempts).toBe(attemptsWhileOpen);

    // A reset (as after the cooldown) restores normal behaviour.
    __resetCagCacheForTests();
    __setCagRedisForTests(redis);
    await expect(getCachedAnswer(packVersionKey())).resolves.toBeNull();
    expect(redis.attempts).toBeGreaterThan(attemptsWhileOpen);
  });
});
