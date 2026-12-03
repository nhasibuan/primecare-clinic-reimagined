/**
 * Semantic (vector) cache for the SIPOLI assistant — the third layer of CAG.
 *
 * Exact-match caching (`cagCache.ts`) needs the same wording; the paraphrase
 * layer makes different wordings produce different keys even when the answer is
 * identical. This module embeds the question with Cloudflare Workers AI
 * (`@cf/baai/bge-m3`, 1024 dims, multilingual) and reuses a cached answer when a
 * near-duplicate question was already answered.
 *
 * Correctness rule: a vector hit may only serve an answer whose deterministic
 * template is byte-identical to the one just computed. The embedding is an
 * accelerator, never an authority — `templateHash` is stored with the vector and
 * checked before anything is returned.
 *
 * Threshold: measured 2026-12-02 on bge-m3/cosine for real clinic questions —
 * same-answer pairs 0.807 and 0.839 ("Gigi buka hari Sabtu?" vs "poli gigi hari
 * sabtu buka jam berapa?" / "dokter gigi sabtu buka?"); different-poli 0.559;
 * out-of-domain 0.384. So the default is 0.80, and the template guard carries
 * the correctness, not the cosine score.
 *
 * Storage (Redis Stack / RediSearch):
 *   index  primecare:cag:vecidx  ON HASH PREFIX primecare:cag:vec:
 *   fields question TEXT, answer TEXT, intent TEXT, templateHash TAG, vector VECTOR
 *   entry  primecare:cag:vec:<sha1(normalized question)>, TTL 6 h
 *
 * Everything fails open: no embedding token, no Redis module, or a slow model
 * simply means "no semantic hit" and the caller computes the answer.
 */

import { createHash } from "crypto";

import { ANSWER_TTL_S } from "./cagCache";
import { ENV } from "./_core/env";

export const SEMANTIC_INDEX = "primecare:cag:vecidx";
export const SEMANTIC_PREFIX = "primecare:cag:vec:";
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
/** Cosine similarity floor; see the header for the measurements behind 0.80. */
export const DEFAULT_SIMILARITY_THRESHOLD = 0.8;
const DECLARED_TAG = "sipoli";
const COMMAND_TIMEOUT_MS = 2_000;
const EMBED_TIMEOUT_MS = 5_000;

/** Structural subset of ioredis used here (tests pass a fake). */
export interface SemanticRedisLike {
  call(command: string, ...args: (string | number | Buffer)[]): Promise<unknown>;
  hset(key: string, ...args: (string | number | Buffer)[]): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export type SemanticHit = {
  answer: string;
  intent: string;
  score: number;
};

export type SemanticLookup = {
  hit: SemanticHit | null;
  /** Reused by the caller to store a new entry without a second model call. */
  embedding: Float32Array | null;
};

export function semanticEntryKey(question: string): string {
  const normalized = question.trim().toLowerCase().replace(/\s+/g, " ");
  return `${SEMANTIC_PREFIX}${createHash("sha1").update(normalized).digest("hex")}`;
}

/** Hash of the deterministic answer: the guard that makes vector hits safe. */
export function templateHash(template: string): string {
  return createHash("sha1").update(template.trim()).digest("hex").slice(0, 16);
}

export function similarityThreshold(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.SEMANTIC_CACHE_THRESHOLD ?? "");
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1
    ? parsed
    : DEFAULT_SIMILARITY_THRESHOLD;
}

function aiEndpoint(env: NodeJS.ProcessEnv): { url: string; token: string } | null {
  const token = (env.CLOUDFLARE_AI_TOKEN ?? "").trim();
  const account = (env.CLOUDFLARE_ACCOUNT_ID ?? "").trim();
  if (!token || !account) return null;
  return {
    url: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBEDDING_MODEL}`,
    token,
  };
}

/** bge-m3 embedding, or null when the layer is unconfigured/unreachable. */
export async function embedQuestion(
  text: string,
  deps: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {}
): Promise<Float32Array | null> {
  const env = deps.env ?? process.env;
  const endpoint = aiEndpoint(env);
  if (!endpoint) return null;
  const fetchImpl = deps.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl(endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${endpoint.token}`,
      },
      body: JSON.stringify({ text: [text] }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      result?: { data?: number[][] };
    };
    const vector = payload.result?.data?.[0];
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) return null;
    return Float32Array.from(vector);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Redis client (one lazy connection, like cagCache)
// ---------------------------------------------------------------------------

let injected: SemanticRedisLike | null | undefined;
let clientPromise: Promise<SemanticRedisLike | null> | null = null;
let indexReady = false;

async function getRedis(): Promise<SemanticRedisLike | null> {
  if (injected !== undefined) return injected;
  if (!ENV.redisUrl) return null;
  if (!clientPromise) {
    clientPromise = (async () => {
      const { default: Redis } = await import("ioredis");
      const client = new Redis(ENV.redisUrl, {
        maxRetriesPerRequest: 1,
        commandTimeout: COMMAND_TIMEOUT_MS,
      });
      client.on("error", () => {});
      return client as unknown as SemanticRedisLike;
    })().catch(() => {
      clientPromise = null;
      return null;
    });
  }
  return clientPromise;
}

/** Creates the vector index once per process; "already exists" is success. */
async function ensureIndex(redis: SemanticRedisLike): Promise<boolean> {
  if (indexReady) return true;
  try {
    await redis.call(
      "FT.CREATE",
      SEMANTIC_INDEX,
      "ON",
      "HASH",
      "PREFIX",
      "1",
      SEMANTIC_PREFIX,
      "SCHEMA",
      "question",
      "TEXT",
      "answer",
      "TEXT",
      "intent",
      "TEXT",
      "templateHash",
      "TAG",
      "vector",
      "VECTOR",
      "HNSW",
      "6",
      "TYPE",
      "FLOAT32",
      "DIM",
      String(EMBEDDING_DIMENSIONS),
      "DISTANCE_METRIC",
      "COSINE"
    );
    indexReady = true;
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // FT.CREATE on an existing index is not a failure.
    if (/already exists/i.test(message)) {
      indexReady = true;
      return true;
    }
    return false;
  }
}

/**
 * FT.SEARCH reply parser. RediSearch answers in two different shapes depending
 * on the protocol/module version:
 *   RESP2: [total, key, [field, value, …], key, [field, value, …], …]
 *   RESP3 (Redis 8 / newer modules, as this account returns):
 *          ["attributes", [], "format", "STRING", "results",
 *           [["id", key, "extra_attributes", [field, value, …], "values", []]],
 *           "total_results", 1, "warning", []]
 * Both are flattened into one field map; null means "no usable hit".
 */
export function parseSearchReply(reply: unknown): Record<string, string> | null {
  if (reply instanceof Map) {
    return parseSearchReply([...(reply as Map<unknown, unknown>).entries()].flat());
  }
  if (!Array.isArray(reply) || reply.length === 0) return null;

  const toRecord = (flat: unknown[]): Record<string, string> => {
    const record: Record<string, string> = {};
    for (let i = 0; i < flat.length - 1; i += 2) {
      const value = flat[i + 1];
      if (typeof value === "string" || typeof value === "number") {
        record[String(flat[i])] = String(value);
      }
    }
    return record;
  };

  // RESP2
  if (typeof reply[0] === "number") {
    if (reply[0] === 0) return null;
    const fields = reply[2];
    return Array.isArray(fields) ? toRecord(fields) : null;
  }

  // RESP3 map, flattened by the client: pairs, with array values kept as-is.
  if (typeof reply[0] === "string") {
    const valueAfter = (key: string): unknown => {
      const index = reply.indexOf(key);
      return index >= 0 ? reply[index + 1] : undefined;
    };
    const docs = valueAfter("results");
    const total = Number(valueAfter("total_results") ?? 0);
    if (total === 0 || !Array.isArray(docs) || docs.length === 0) return null;

    const doc = docs[0];
    if (doc instanceof Map) {
      return parseSearchReply([...(doc as Map<unknown, unknown>).entries()].flat());
    }
    if (!Array.isArray(doc)) return null;

    const extraIndex = doc.indexOf("extra_attributes");
    if (extraIndex >= 0 && Array.isArray(doc[extraIndex + 1])) {
      return toRecord(doc[extraIndex + 1] as unknown[]);
    }
    return toRecord(doc);
  }

  return null;
}

/**
 * Nearest cached question within the threshold *and* with the same template.
 * `template` is the deterministic answer just computed for this question.
 */
export async function semanticLookup(
  question: string,
  template: string,
  deps: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    redis?: SemanticRedisLike | null;
  } = {}
): Promise<SemanticLookup> {
  const env = deps.env ?? process.env;
  const embedding = await embedQuestion(question, { env, fetchImpl: deps.fetchImpl });
  if (!embedding) return { hit: null, embedding: null };

  const redis = deps.redis !== undefined ? deps.redis : await getRedis();
  if (!redis) return { hit: null, embedding };
  if (!(await ensureIndex(redis))) return { hit: null, embedding };

  try {
    const reply = (await redis.call(
      "FT.SEARCH",
      SEMANTIC_INDEX,
      "*=>[KNN 1 @vector $B AS distance]",
      "PARAMS",
      "2",
      "B",
      Buffer.from(embedding.buffer),
      "SORTBY",
      "distance",
      "RETURN",
      "4",
      "answer",
      "intent",
      "templateHash",
      "distance",
      "DIALECT",
      "2",
      "LIMIT",
      "0",
      "1"
    )) as unknown[];

    const doc = parseSearchReply(reply);
    if (!doc) return { hit: null, embedding };

    // Guards: same deterministic answer, and above the measured threshold.
    if (doc.templateHash !== templateHash(template)) return { hit: null, embedding };
    const score = 1 - Number(doc.distance ?? 1);
    if (!(score >= similarityThreshold(env))) return { hit: null, embedding };
    if (!doc.answer || !doc.intent) return { hit: null, embedding };

    return { hit: { answer: doc.answer, intent: doc.intent, score }, embedding };
  } catch {
    return { hit: null, embedding };
  }
}

/** Stores (or refreshes) one vector entry with the answer actually served. */
export async function semanticStore(
  question: string,
  template: string,
  answer: string,
  intent: string,
  embedding: Float32Array | null,
  deps: { redis?: SemanticRedisLike | null } = {}
): Promise<void> {
  if (!embedding) return;
  const redis = deps.redis !== undefined ? deps.redis : await getRedis();
  if (!redis) return;
  if (!(await ensureIndex(redis))) return;

  const key = semanticEntryKey(question);
  try {
    await redis.hset(
      key,
      "question",
      question,
      "answer",
      answer,
      "intent",
      intent,
      "templateHash",
      templateHash(template),
      "vector",
      Buffer.from(embedding.buffer)
    );
    await redis.expire(key, ANSWER_TTL_S);
  } catch {
    /* cache write is best-effort */
  }
}

/** Test seams. */
export function __setSemanticRedisForTests(redis: SemanticRedisLike | null | undefined): void {
  injected = redis;
}

export function __resetSemanticCacheForTests(): void {
  injected = undefined;
  clientPromise = null;
  indexReady = false;
}

/** Exported for diagnostics/logging only. */
export const SEMANTIC_DECLARED_TAG = DECLARED_TAG;
