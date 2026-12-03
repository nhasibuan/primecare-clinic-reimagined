/** Latency probe: how long do the Redis-backed limiter and CAG cache take? */
import "dotenv/config";
import { createRateLimiter } from "../server/rateLimiterFactory";
import {
  answerKey,
  getCachedAnswer,
  readPackVersion,
  recordAsk,
  setCachedAnswer,
} from "../server/cagCache";

const timeIt = async (label: string, run: () => Promise<unknown>) => {
  const started = Date.now();
  await run();
  console.log(`${label}: ${Date.now() - started}ms`);
};

const limiter = createRateLimiter({ maxRequests: 100, windowMs: 60_000 }, "probe:latency");
// The factory upgrades to Redis asynchronously; give the connection a moment.
await new Promise(resolve => setTimeout(resolve, 1_500));

await timeIt("limiter.attempt (cold)", () => limiter.attempt("probe-1"));
await timeIt("limiter.attempt (warm)", () => limiter.attempt("probe-2"));
await timeIt("readPackVersion", () => readPackVersion());

const key = answerKey(0, "2026-12-02", "probe question");
await timeIt("setCachedAnswer", () => setCachedAnswer(key, { answer: "a", intent: "status" }));
await timeIt("getCachedAnswer", () => getCachedAnswer(key));
await timeIt("recordAsk", () =>
  recordAsk({ day: "2026-12-02", intent: "status", cached: true, llm: "none", latencyMs: 1 })
);
process.exit(0);
