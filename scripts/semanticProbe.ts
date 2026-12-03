/**
 * Diagnostic for the semantic cache against a real RediSearch instance.
 *
 *   npx tsx scripts/semanticProbe.ts "question A" "question B"
 */
import "dotenv/config";
import Redis from "ioredis";
import { EMBEDDING_DIMENSIONS, SEMANTIC_INDEX, embedQuestion } from "../server/semanticCache";

const [a = "Gigi buka hari Sabtu?", b = "dokter gigi sabtu buka?"] = process.argv.slice(2);
const url = process.env.REDIS_URL;
if (!url) {
  console.error("REDIS_URL not set");
  process.exit(2);
}

const va = await embedQuestion(a);
const vb = await embedQuestion(b);
if (!va || !vb) {
  console.error("embedding failed (token/account missing?)");
  process.exit(2);
}
const dot = (x: Float32Array, y: Float32Array) => {
  let s = 0;
  for (let i = 0; i < x.length; i += 1) s += x[i] * y[i];
  return s;
};
const norm = (x: Float32Array) => Math.sqrt(dot(x, x));
console.log(`dims=${EMBEDDING_DIMENSIONS} cosine(A,B)=${(dot(va, vb) / (norm(va) * norm(vb))).toFixed(4)}`);

const redis = new Redis(url, { maxRetriesPerRequest: 1, commandTimeout: 5_000 });
redis.on("error", () => {});

try {
  const info = (await redis.call("FT.INFO", SEMANTIC_INDEX)) as unknown[];
  console.log("index present, numDocs =", info[info.indexOf("num_docs") + 1]);
} catch (error) {
  console.log("FT.INFO failed:", (error as Error).message);
}

try {
  const reply = await redis.call(
    "FT.SEARCH",
    SEMANTIC_INDEX,
    "*=>[KNN 1 @vector $B AS distance]",
    "PARAMS",
    "2",
    "B",
    Buffer.from(vb.buffer),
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
  );
  console.log("FT.SEARCH reply:", JSON.stringify(reply).slice(0, 600));
} catch (error) {
  console.log("FT.SEARCH failed:", (error as Error).message);
}

redis.disconnect();
process.exit(0);
