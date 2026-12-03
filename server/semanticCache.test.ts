import { beforeEach, describe, expect, it, vi } from "vitest";

import { ANSWER_TTL_S } from "./cagCache";
import {
  DEFAULT_SIMILARITY_THRESHOLD,
  EMBEDDING_DIMENSIONS,
  SEMANTIC_INDEX,
  __resetSemanticCacheForTests,
  __setSemanticRedisForTests,
  parseSearchReply,
  semanticEntryKey,
  semanticLookup,
  semanticStore,
  similarityThreshold,
  templateHash,
  type SemanticRedisLike,
} from "./semanticCache";

const ENV = { CLOUDFLARE_AI_TOKEN: "test-token", CLOUDFLARE_ACCOUNT_ID: "acct-123" };
const TEMPLATE = "Poli Gigi tutup hari Sabtu. Jadwal berikutnya: Rabu 16.30–21.00 WITA.";

const vector = (fill = 0.1) => Array.from({ length: EMBEDDING_DIMENSIONS }, () => fill);

class FakeRedis implements SemanticRedisLike {
  readonly calls: Array<{ command: string; args: unknown[] }> = [];
  readonly writes: Array<{ key: string; args: unknown[] }> = [];
  readonly expiries: Array<{ key: string; seconds: number }> = [];
  searchReply: unknown[] = [0];
  createAttempts = 0;
  failCreate = false;
  failSearch = false;

  async call(command: string, ...args: (string | number | Buffer)[]): Promise<unknown> {
    this.calls.push({ command, args });
    if (command === "FT.CREATE") {
      this.createAttempts += 1;
      if (this.failCreate) throw new Error("index already exists");
      if (this.createAttempts > 1) throw new Error("Index already exists");
      return "OK";
    }
    if (command === "FT.SEARCH") {
      if (this.failSearch) throw new Error("unknown index");
      return this.searchReply;
    }
    return "OK";
  }

  async hset(key: string, ...args: (string | number | Buffer)[]): Promise<unknown> {
    this.writes.push({ key, args });
    return 1;
  }

  async expire(key: string, seconds: number): Promise<unknown> {
    this.expiries.push({ key, seconds });
    return 1;
  }
}

const embedFetch = (fill = 0.1) =>
  vi.fn(async () => ({
    ok: true,
    json: async () => ({ result: { data: [vector(fill)] } }),
  })) as unknown as typeof fetch;

let redis: FakeRedis;

beforeEach(() => {
  __resetSemanticCacheForTests();
  redis = new FakeRedis();
  __setSemanticRedisForTests(redis);
});

describe("keys and threshold", () => {
  it("builds a prefixed sha1 key from the normalized question", () => {
    const a = semanticEntryKey("Gigi buka hari Sabtu?");
    expect(a).toMatch(/^primecare:cag:vec:[0-9a-f]{40}$/);
    expect(semanticEntryKey("  gigi   BUKA hari sabtu? ")).toBe(a);
  });

  it("defaults to the measured 0.80 threshold and accepts an override", () => {
    expect(similarityThreshold({})).toBe(DEFAULT_SIMILARITY_THRESHOLD);
    expect(DEFAULT_SIMILARITY_THRESHOLD).toBe(0.8);
    expect(similarityThreshold({ SEMANTIC_CACHE_THRESHOLD: "0.86" })).toBe(0.86);
    expect(similarityThreshold({ SEMANTIC_CACHE_THRESHOLD: "nonsense" })).toBe(0.8);
  });
});

describe("semanticLookup", () => {
  const replyFor = (distance: string, hash: string) => [
    1,
    "primecare:cag:vec:abc",
    ["answer", "Poli Gigi tutup hari Sabtu.", "intent", "poli_status", "templateHash", hash, "distance", distance],
  ];

  it("returns a hit when the template matches and the score clears the floor", async () => {
    redis.searchReply = replyFor("0.15", templateHash(TEMPLATE)); // 1 - 0.15 = 0.85
    const { hit } = await semanticLookup("dokter gigi sabtu buka?", TEMPLATE, {
      env: ENV,
      fetchImpl: embedFetch(),
    });
    expect(hit).toMatchObject({ answer: "Poli Gigi tutup hari Sabtu.", intent: "poli_status" });
    expect(hit?.score).toBeCloseTo(0.85, 5);
  });

  it("refuses a near-duplicate whose deterministic answer differs", async () => {
    redis.searchReply = replyFor("0.05", templateHash("Poli Kandungan tutup hari Sabtu."));
    const { hit } = await semanticLookup("kandungan sabtu buka?", TEMPLATE, {
      env: ENV,
      fetchImpl: embedFetch(),
    });
    expect(hit).toBeNull();
  });

  it("refuses a match below the similarity floor", async () => {
    redis.searchReply = replyFor("0.41", templateHash(TEMPLATE)); // 0.59
    const { hit } = await semanticLookup("jam buka poli umum", TEMPLATE, {
      env: ENV,
      fetchImpl: embedFetch(),
    });
    expect(hit).toBeNull();
  });

  it("does nothing without a Workers AI token", async () => {
    const fetchImpl = embedFetch();
    const { hit } = await semanticLookup("Gigi buka hari Sabtu?", TEMPLATE, { env: {}, fetchImpl });
    expect(hit).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(redis.calls).toHaveLength(0);
  });

  it("fails open when the index or search breaks", async () => {
    redis.failSearch = true;
    redis.searchReply = replyFor("0.05", templateHash(TEMPLATE));
    await expect(
      semanticLookup("Gigi buka hari Sabtu?", TEMPLATE, { env: ENV, fetchImpl: embedFetch() })
    ).resolves.toMatchObject({ hit: null });
  });

  it("creates the index once per process", async () => {
    redis.searchReply = replyFor("0.05", templateHash(TEMPLATE));
    await semanticLookup("a", TEMPLATE, { env: ENV, fetchImpl: embedFetch() });
    await semanticLookup("b", TEMPLATE, { env: ENV, fetchImpl: embedFetch() });
    expect(redis.createAttempts).toBe(1);
    expect(redis.calls.find(call => call.command === "FT.CREATE")?.args[0]).toBe(SEMANTIC_INDEX);
  });
});

describe("semanticStore", () => {
  it("writes the vector, payload and a 6-hour TTL", async () => {
    await semanticStore("Gigi buka hari Sabtu?", TEMPLATE, "Poli Gigi tutup hari Sabtu.", "poli_status", Float32Array.from(vector(0.25)));

    expect(redis.writes).toHaveLength(1);
    const [{ key, args }] = redis.writes;
    expect(key).toBe(semanticEntryKey("Gigi buka hari Sabtu?"));
    const map = new Map<string, unknown>();
    for (let i = 0; i < args.length - 1; i += 2) map.set(String(args[i]), args[i + 1]);
    expect(map.get("templateHash")).toBe(templateHash(TEMPLATE));
    expect(map.get("answer")).toBe("Poli Gigi tutup hari Sabtu.");
    expect((map.get("vector") as Buffer).length).toBe(EMBEDDING_DIMENSIONS * 4);
    expect(redis.expiries[0]).toEqual({ key, seconds: ANSWER_TTL_S });
  });

  it("skips the write without an embedding", async () => {
    await semanticStore("q", TEMPLATE, "a", "status", null);
    expect(redis.writes).toHaveLength(0);
  });
});

describe("parseSearchReply", () => {
  const fields = ["answer", "A", "intent", "status", "templateHash", "abc", "distance", "0.1"];

  it("parses the classic RESP2 array", () => {
    expect(parseSearchReply([1, "primecare:cag:vec:x", fields])).toEqual({
      answer: "A",
      intent: "status",
      templateHash: "abc",
      distance: "0.1",
    });
    expect(parseSearchReply([0])).toBeNull();
  });

  it("parses the RESP3 map shape returned by Redis 8 / newer modules", () => {
    const reply = [
      "attributes", [],
      "format", "STRING",
      "results", [["id", "primecare:cag:vec:x", "extra_attributes", fields, "values", []]],
      "total_results", 1,
      "warning", [],
    ];
    expect(parseSearchReply(reply)).toEqual({
      answer: "A",
      intent: "status",
      templateHash: "abc",
      distance: "0.1",
    });
    expect(parseSearchReply(["results", [], "total_results", 0])).toBeNull();
  });

  it("returns null for anything unrecognisable", () => {
    expect(parseSearchReply(null)).toBeNull();
    expect(parseSearchReply([])).toBeNull();
    expect(parseSearchReply([42])).toBeNull();
  });
});
