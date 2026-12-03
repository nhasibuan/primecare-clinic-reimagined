import { describe, expect, it, vi } from "vitest";

import {
  OPENROUTER_FREE_ROUTER,
  STATIC_FREE_FALLBACKS,
  fetchFreeChatModels,
  resolveModelChain,
  selectFreeChatModels,
} from "./openrouterCatalog";

describe("selectFreeChatModels", () => {
  it("keeps only free text models, ordered by context high→low", () => {
    const ids = selectFreeChatModels([
      { id: "paid/model", context_length: 900_000, architecture: { output_modalities: ["text"] } },
      { id: "small/model:free", context_length: 8_000, architecture: { output_modalities: ["text"] } },
      { id: "big/model:free", context_length: 1_000_000, architecture: { output_modalities: ["text"] } },
      { id: "embed/model:free", context_length: 512, architecture: { output_modalities: ["embeddings"] } },
      { id: "noarch/model:free" },
    ]);
    expect(ids).toEqual(["big/model:free", "small/model:free"]);
  });
});

describe("resolveModelChain", () => {
  it("puts the primary first, dedupes, and ends at openrouter/free", () => {
    const chain = resolveModelChain("primary/model:free", {
      catalog: ["primary/model:free", "a/model:free", "b/model:free", "c/model:free"],
      limit: 2,
    });
    expect(chain).toEqual(["primary/model:free", "a/model:free", "b/model:free", OPENROUTER_FREE_ROUTER]);
  });

  it("honours an operator override", () => {
    const chain = resolveModelChain("primary:free", {
      fallbackOverride: "x/model:free, y/model:free",
      limit: 2,
    });
    expect(chain).toEqual(["primary:free", "x/model:free", "y/model:free", OPENROUTER_FREE_ROUTER]);
  });

  it("falls back to the static catalog before any fetch", () => {
    const chain = resolveModelChain("primary:free", { limit: 1 });
    expect(chain).toHaveLength(3);
    expect(chain[0]).toBe("primary:free");
    expect(STATIC_FREE_FALLBACKS).toContain(chain[1]);
    expect(chain[2]).toBe(OPENROUTER_FREE_ROUTER);
  });
});

describe("fetchFreeChatModels", () => {
  it("returns the filtered catalog and validates the response shape", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "b/model:free", context_length: 100, architecture: { output_modalities: ["text"] } },
          { id: "a/model:free", context_length: 200, architecture: { output_modalities: ["text"] } },
        ],
      }),
    })) as unknown as typeof fetch;

    await expect(fetchFreeChatModels(fetchImpl)).resolves.toEqual(["a/model:free", "b/model:free"]);
  });

  it("degrades to the static list when the catalog is unreachable", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    await expect(fetchFreeChatModels(fetchImpl)).resolves.toEqual([...STATIC_FREE_FALLBACKS]);
  });
});
