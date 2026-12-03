/**
 * Redis-backed CAG cache for the SIPOLI assistant.
 *
 * Ports the caching half of the Cloudflare Worker in `/g/sipoli` (`src/worker.ts`:
 * `answer_cache` keyed by a version prefix, 6-hour answer TTL, `ask_log`) onto
 * the same `REDIS_URL` switch the rate limiter already uses:
 *
 *   REDIS_URL set   → pack, answers, and the ask log are shared across instances
 *   REDIS_URL unset → reads always miss, writes are no-ops; behaviour is
 *                     exactly what it was before this module existed
 *
 * Contracts:
 *   1. Never throws. A cache miss and a cache outage are the same outcome for
 *      the caller: recompute from `shared/assistant/engine.ts`, which stays the
 *      single source of truth. Nothing here may fail a request.
 *   2. Never blocks a response. Writes are fire-and-forget (`void`).
 *   3. Cache only schedule questions and deterministic answers — the same
 *      boundary as SIPOLI's `answer_cache`. No patient or clinical data.
 *   4. Answers are keyed by pack version + WITA date, so an admin schedule
 *      change (`bumpPackVersion`) and midnight both invalidate them even though
 *      the TTL is 6 hours.
 *
 * Keys, following the project skill's `<app>:<entity>:<id>` convention:
 *   primecare:cag:pack:ver                  monotonically increasing epoch
 *   primecare:cag:pack:<ver>:<date>         knowledge pack text, TTL 5 min
 *   primecare:cag:ans:<ver>:<date>:<sha1>   answer JSON, TTL 6 h
 *   primecare:cag:ask                       XADD stream, MAXLEN ~ 10000
 */

import { createHash } from "crypto";

import { ENV } from "./_core/env";

/** 5 minutes, matching the Worker's schedule-snapshot TTL. */
export const PACK_TTL_S = 5 * 60;
/** 6 hours, matching the Worker's `ANSWER_TTL_S`. */
export const ANSWER_TTL_S = 6 * 60 * 60;
/** Short TTL for a fallback answer, so a model hiccup is retried within a minute. */
export const ANSWER_RETRY_TTL_S = 60;
/** Bounded analytics stream so the 30 MB Essentials database cannot fill up. */
export const ASK_STREAM_MAXLEN = 10_000;
/** Consecutive failures before the cache is bypassed for a cooldown. */
const FAILURE_THRESHOLD = 3;
const DEGRADED_COOLDOWN_MS = 30_000;
const KEY_PREFIX = "primecare:cag";

/**
 * Structural subset of ioredis used here. Kept structural (like `RedisLike` in
 * redisRateLimiter.ts) so tests can pass a plain fake and no ioredis type
 * leaks into call sites.
 */
export interface CagRedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: "EX", ttlSeconds: number): Promise<unknown>;
  incrby(key: string, increment: number): Promise<number>;
  xadd(key: string, ...args: string[]): Promise<string>;
}

export type CachedAnswer = {
  answer: string;
  intent: string;
  /** Paraphrase provenance at write time: `ok`, `disabled`, `skipped:intent`, … */
  llm?: string;
  model?: string | null;
};

export type AskLogEntry = {
  /** WITA date, `YYYY-MM-DD`. */
  day: string;
  intent: string;
  cached: boolean;
  /** `none` until the paraphrase layer exists; mirrors SIPOLI's `llm` column. */
  llm: string;
  latencyMs: number;
};

// ---------------------------------------------------------------------------
// Key builders (pure, exported so tests can assert the shape)
// ---------------------------------------------------------------------------

export function packVersionKey(): string {
  return `${KEY_PREFIX}:pack:ver`;
}

export function packKey(version: number, dateIso: string): string {
  return `${KEY_PREFIX}:pack:${version}:${dateIso}`;
}

/** Case- and whitespace-insensitive question hash, bound to version and date. */
export function answerKey(version: number, dateIso: string, question: string): string {
  const normalized = question.trim().toLowerCase().replace(/\s+/g, " ");
  const digest = createHash("sha1")
    .update(`${normalized}|${dateIso}|${version}`)
    .digest("hex");
  return `${KEY_PREFIX}:ans:${version}:${dateIso}:${digest}`;
}

export function askStreamKey(): string {
  return `${KEY_PREFIX}:ask`;
}

// ---------------------------------------------------------------------------
// Connection (one lazy client for the whole process — Essentials allows ~30)
// ---------------------------------------------------------------------------

/** `undefined` = follow REDIS_URL, `null` = forced off, object = injected (tests). */
let injected: CagRedisLike | null | undefined;
let clientPromise: Promise<CagRedisLike | null> | null = null;
let consecutiveFailures = 0;
let disabledUntil = 0;
let nextWarnAt = 0;

async function getRedis(): Promise<CagRedisLike | null> {
  if (injected !== undefined) return injected;
  if (!ENV.redisUrl) return null;
  if (!clientPromise) {
    clientPromise = (async () => {
      const { default: Redis } = await import("ioredis");
      const client = new Redis(ENV.redisUrl, {
        maxRetriesPerRequest: 1,
        // Redis Cloud Essentials is pinned to a region chosen at signup; the
        // one measured on this host sits ~242 ms away, so a cold connect plus
        // one command already exceeds a 500 ms budget.
        commandTimeout: 2_000,
      });
      // Reconnect errors must not crash the process; every command failure is
      // handled per-call by `withRedis`.
      client.on("error", () => {});
      return client as unknown as CagRedisLike;
    })().catch(error => {
      noteFailure("connect", error);
      clientPromise = null;
      return null;
    });
  }
  return clientPromise;
}

function noteFailure(operation: string, error: unknown): void {
  consecutiveFailures += 1;
  if (consecutiveFailures >= FAILURE_THRESHOLD) {
    disabledUntil = Date.now() + DEGRADED_COOLDOWN_MS;
  }
  const now = Date.now();
  if (now < nextWarnAt) return;
  nextWarnAt = now + DEGRADED_COOLDOWN_MS;
  console.warn(
    JSON.stringify({
      timestamp: new Date(now).toISOString(),
      level: "warn",
      component: "cagCache",
      message: `CAG cache degraded (op=${operation}); serving from the deterministic engine.`,
      error: error instanceof Error ? error.message : "Unknown",
    })
  );
}

/** Runs one command with fail-open semantics; `null` means "recompute". */
async function withRedis<T>(operation: string, run: (redis: CagRedisLike) => Promise<T>): Promise<T | null> {
  if (Date.now() < disabledUntil) return null;
  const redis = await getRedis();
  if (!redis) return null;
  try {
    const value = await run(redis);
    consecutiveFailures = 0;
    return value;
  } catch (error) {
    noteFailure(operation, error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pack epoch
// ---------------------------------------------------------------------------

/** Current pack epoch; missing or unreadable counts as 0 (no schedule edit yet). */
export async function readPackVersion(): Promise<number> {
  const raw = await withRedis("readPackVersion", redis => redis.get(packVersionKey()));
  const version = Number(raw ?? "");
  // 0 is a valid epoch: the first admin schedule save bumps it to 1, so the
  // cold-start keys and the bumped keys can never collide.
  return Number.isFinite(version) && version >= 0 ? version : 0;
}

/**
 * Invalidates pack + answer keys. Called after an admin schedule save; answers
 * computed under the old epoch can no longer be hit because the epoch is part
 * of their key, so no key scan or delete is needed (SCAN-only policy).
 */
export async function bumpPackVersion(): Promise<void> {
  await withRedis("bumpPackVersion", redis => redis.incrby(packVersionKey(), 1));
}

// ---------------------------------------------------------------------------
// Knowledge pack (read-through, warmed ahead of the paraphrase layer)
// ---------------------------------------------------------------------------

/**
 * Returns the knowledge pack for this epoch/day, building and caching it on
 * miss. Today only the (future) LLM paraphrase layer consumes it, so callers
 * warm it in the background; the deterministic engine never needs it.
 */
export async function readThroughKnowledgePack(
  version: number,
  dateIso: string,
  build: () => string
): Promise<string> {
  const key = packKey(version, dateIso);
  const cached = await withRedis("getPack", redis => redis.get(key));
  if (cached) return cached;
  const pack = build();
  await withRedis("setPack", redis => redis.set(key, pack, "EX", PACK_TTL_S));
  return pack;
}

// ---------------------------------------------------------------------------
// Deterministic answers
// ---------------------------------------------------------------------------

export async function getCachedAnswer(key: string): Promise<CachedAnswer | null> {
  const raw = await withRedis("getAnswer", redis => redis.get(key));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as CachedAnswer).answer === "string" &&
      typeof (parsed as CachedAnswer).intent === "string"
    ) {
      const value = parsed as CachedAnswer;
      return {
        answer: value.answer,
        intent: value.intent,
        ...(typeof value.llm === "string" ? { llm: value.llm } : {}),
        ...(typeof value.model === "string" || value.model === null
          ? { model: value.model }
          : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function setCachedAnswer(
  key: string,
  value: CachedAnswer,
  ttlSeconds: number = ANSWER_TTL_S
): Promise<void> {
  await withRedis("setAnswer", redis =>
    redis.set(key, JSON.stringify(value), "EX", ttlSeconds)
  );
}

// ---------------------------------------------------------------------------
// Ask log (bounded stream; drained by analytics, never read on the hot path)
// ---------------------------------------------------------------------------

export async function recordAsk(entry: AskLogEntry): Promise<void> {
  await withRedis("recordAsk", redis =>
    redis.xadd(
      askStreamKey(),
      "MAXLEN",
      "~",
      String(ASK_STREAM_MAXLEN),
      "*",
      "day",
      entry.day,
      "intent",
      entry.intent,
      "cached",
      entry.cached ? "1" : "0",
      "llm",
      entry.llm,
      "latency_ms",
      String(entry.latencyMs)
    )
  );
}

// ---------------------------------------------------------------------------
// Test seams
// ---------------------------------------------------------------------------

/** Injects a fake client (`null` forces the disabled path); no-op in production. */
export function __setCagRedisForTests(redis: CagRedisLike | null | undefined): void {
  injected = redis;
}

/** Clears the injected client, the circuit breaker, and the cached promise. */
export function __resetCagCacheForTests(): void {
  injected = undefined;
  clientPromise = null;
  consecutiveFailures = 0;
  disabledUntil = 0;
  nextWarnAt = 0;
}
