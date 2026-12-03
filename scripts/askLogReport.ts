/**
 * ask_log report — the measurement that decides whether a semantic cache is
 * worth building.
 *
 *   pnpm cag:asklog            # today
 *   pnpm cag:asklog 2026-12-02 # one WITA day
 *
 * Reads the bounded `primecare:cag:ask` stream (no question text is stored, by
 * design) and prints: volume, cached share, paraphrase outcomes, latency.
 *
 * How to read it: `cached = 0` means the request missed the cache and had to be
 * computed (and possibly paraphrased). A high uncached share with repeated
 * intents is the signal that near-duplicate phrasings are being paid for twice —
 * that is when a vector/semantic cache earns its keep. Below ~30 % uncached on
 * a few hundred requests/day, exact-match caching is still doing the work.
 */
import "dotenv/config";
import Redis from "ioredis";

const url = process.env.REDIS_URL?.trim();
if (!url) {
  console.error("REDIS_URL belum diset — ask_log hanya ada kalau Redis aktif.");
  process.exit(2);
}

const day = process.argv[2]?.trim();
const client = new Redis(url, { maxRetriesPerRequest: 1, commandTimeout: 2_000 });
client.on("error", () => {});

type Entry = Record<string, string>;

const raw = (await client.xrange("primecare:cag:ask", "-", "+")) as [string, string[]][];
client.disconnect();

const entries: Entry[] = raw.map(([id, fields]) => {
  const entry: Entry = { id };
  for (let i = 0; i < fields.length; i += 2) entry[fields[i]] = fields[i + 1];
  return entry;
});

const rows = day ? entries.filter(entry => entry.day === day) : entries;
if (rows.length === 0) {
  console.log(`Tidak ada entri ask_log${day ? ` untuk ${day}` : ""} (total stream: ${entries.length}).`);
  process.exit(0);
}

const count = (key: string) => {
  const map = new Map<string, number>();
  for (const row of rows) map.set(row[key] ?? "?", (map.get(row[key] ?? "?") ?? 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
};
const pct = (n: number) => `${((n / rows.length) * 100).toFixed(1)}%`;
const latencies = rows.map(row => Number(row.latency_ms ?? 0)).sort((a, b) => a - b);
const quantile = (q: number) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * q))];

console.log(`ask_log${day ? ` ${day}` : ""}: ${rows.length} entri\n`);
console.log("cached:");
for (const [value, n] of count("cached")) {
  console.log(`  ${value === "1" ? "hit " : "miss"}  ${String(n).padStart(4)}  ${pct(n)}`);
}
console.log("\nintent:");
for (const [value, n] of count("intent")) console.log(`  ${value.padEnd(14)} ${String(n).padStart(4)}  ${pct(n)}`);
console.log("\nparaphrase (llm):");
for (const [value, n] of count("llm")) console.log(`  ${value.padEnd(20)} ${String(n).padStart(4)}  ${pct(n)}`);
console.log(
  `\nlatency ms: p50=${quantile(0.5)} p90=${quantile(0.9)} max=${latencies[latencies.length - 1]}`
);
const misses = rows.filter(row => row.cached === "0").length;
console.log(
  `\nSinyal semantic cache: ${pct(misses)} request miss (${misses}/${rows.length}). ` +
    `Ambang praktis: >30% miss dengan intent berulang pada volume ratusan/hari.`
);
