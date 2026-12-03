/**
 * Free-model catalog for the OpenRouter paraphrase layer.
 *
 * The paraphrase call is the only model call in this app, and the free tier is
 * unreliable in three observable ways (all measured 2026-12-02): 5–8 s reasoning
 * latency, `bad_response` for empty completions, and `429` on popular slugs.
 * So the primary model gets a short fallback chain built from the `:free`
 * catalog, ordered by context length high→low — the same ordering the OpenRouter
 * catalog UI applies (`order=context-high-to-low`).
 *
 * Note: `output_modalities=embeddings` yields **zero** models in the whole
 * catalog (433 models, 0 embedding endpoints), so the ordering can only be
 * applied to chat models. See README "Paraphrase layer".
 *
 * The chain exists to survive provider hiccups, not to shop for quality: every
 * attempt costs one request against the free tier's 50/day cap, so it is capped
 * at `limit` fallbacks and only walked on retryable provider errors.
 */

export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

/** Last resort: OpenRouter routes it to whichever free model fits. */
export const OPENROUTER_FREE_ROUTER = "openrouter/free";

/**
 * Snapshot of the `:free` text catalog on 2026-12-02, context high→low. Used
 * until the live catalog has been fetched once (and whenever that fetch fails).
 */
export const STATIC_FREE_FALLBACKS = [
  "baidu/ernie-5.5-flash-preview:free",
  "scaledown/toolcall:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "nvidia/nemotron-3.5-lightning:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "liquid/lfm-3-1.7b:free",
  "recursive/flint-v1.0:free",
  "google/gemma-4-26b-a4b-it:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
] as const;

const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 5_000;

type CatalogModel = {
  id?: unknown;
  context_length?: unknown;
  architecture?: { output_modalities?: unknown };
};

let cachedCatalog: { fetchedAt: number; ids: string[] } | null = null;
let inflight: Promise<string[]> | null = null;

/** `:free` chat models, ordered by context length high→low. */
export function selectFreeChatModels(models: CatalogModel[]): string[] {
  return models
    .filter(model => {
      if (typeof model.id !== "string" || !model.id.endsWith(":free")) return false;
      const modalities = model.architecture?.output_modalities;
      return Array.isArray(modalities) && modalities.includes("text");
    })
    .sort((a, b) => Number(b.context_length ?? 0) - Number(a.context_length ?? 0))
    .map(model => model.id as string);
}

/** Fetch the live catalog; never throws (falls back to the static list). */
export async function fetchFreeChatModels(
  fetchImpl: typeof fetch = fetch
): Promise<string[]> {
  // A custom fetch is a test seam: bypass the cache so each call is observable.
  const useCache = fetchImpl === fetch;
  if (useCache && cachedCatalog && Date.now() - cachedCatalog.fetchedAt < CATALOG_TTL_MS) {
    return cachedCatalog.ids;
  }
  if (inflight && useCache) return inflight;

  inflight = (async () => {
    try {
      const response = await fetchImpl(OPENROUTER_MODELS_URL, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`catalog HTTP ${response.status}`);
      const payload = (await response.json()) as { data?: CatalogModel[] };
      const ids = selectFreeChatModels(payload.data ?? []);
      if (ids.length === 0) throw new Error("catalog listed no free chat models");
      if (useCache) cachedCatalog = { fetchedAt: Date.now(), ids };
      return ids;
    } catch {
      return [...STATIC_FREE_FALLBACKS];
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

/** Fire-and-forget catalog refresh so request paths never await it. */
export function warmFreeModelCatalog(): void {
  if (cachedCatalog) return;
  void fetchFreeChatModels().catch(() => {});
}

/**
 * `[primary, …fallbacks]`, deduped, fallbacks capped at `limit`, with
 * `openrouter/free` last. `OPENROUTER_FALLBACK_MODELS` (comma-separated)
 * overrides the catalog-derived list when an operator wants a fixed chain.
 */
export function resolveModelChain(
  primary: string,
  options: {
    limit?: number;
    fallbackOverride?: string;
    catalog?: string[];
  } = {}
): string[] {
  const limit = options.limit ?? 2;
  const override = (options.fallbackOverride ?? "").trim();
  const candidates = override
    ? override.split(",").map(id => id.trim()).filter(Boolean)
    : (options.catalog ?? cachedCatalog?.ids ?? [...STATIC_FREE_FALLBACKS]);

  const chain: string[] = [primary];
  for (const id of candidates) {
    if (!id || chain.includes(id)) continue;
    chain.push(id);
    // primary + at most `limit` fallbacks, then the router below
    if (chain.length === limit + 1) break;
  }
  if (!chain.includes(OPENROUTER_FREE_ROUTER)) chain.push(OPENROUTER_FREE_ROUTER);
  return chain;
}
