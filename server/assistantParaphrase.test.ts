import { describe, expect, it, vi } from "vitest";

import { OpenRouterError, type ChatResult } from "./_core/openrouter";
import {
  PARAPHRASE_INTENTS,
  isParaphraseEnabled,
  normalizeParaphrase,
  paraphraseAnswer,
  paraphraseIsSafe,
  paraphraseWithBudget,
} from "./assistantParaphrase";

const CLOSED_TEMPLATE =
  "Poli Gigi tutup hari Sabtu. Jadwal berikutnya: Rabu 16.30–21.00 WITA.";
const OPEN_TEMPLATE =
  "Sekarang Rabu, 12.30 WITA. Yang buka: Poli Umum (09.00–21.00) WITA.";

const result = (text: string): ChatResult => ({
  text,
  model: "test/model",
  usage: null,
  latencyMs: 5,
});

describe("isParaphraseEnabled", () => {
  it("requires a key", () => {
    expect(isParaphraseEnabled({})).toBe(false);
    expect(isParaphraseEnabled({ OPENROUTER_API_KEY: "   " })).toBe(false);
    expect(isParaphraseEnabled({ OPENROUTER_API_KEY: "sk-or-v1-test" })).toBe(true);
  });

  it("honours the kill switch", () => {
    for (const flag of ["off", "0", "false", "OFF"]) {
      expect(
        isParaphraseEnabled({ OPENROUTER_API_KEY: "sk-or-v1-test", ASSISTANT_PARAPHRASE: flag })
      ).toBe(false);
    }
    expect(
      isParaphraseEnabled({ OPENROUTER_API_KEY: "sk-or-v1-test", ASSISTANT_PARAPHRASE: "on" })
    ).toBe(true);
  });
});

describe("intent allow-list", () => {
  it("covers schedule intents only", () => {
    expect([...PARAPHRASE_INTENTS].sort()).toEqual(
      ["day_list", "poli_status", "poli_week", "status", "weekday_list"].sort()
    );
    for (const intent of ["emergency", "medical", "out_of_domain", "fallback"] as const) {
      expect(PARAPHRASE_INTENTS.has(intent)).toBe(false);
    }
  });
});

describe("paraphraseIsSafe", () => {
  it("accepts a faithful rewrite", () => {
    expect(
      paraphraseIsSafe(
        "Poli Gigi tutup pada hari Sabtu, ya. Jadwal terdekat berikutnya hari Rabu pukul 16.30–21.00 WITA.",
        CLOSED_TEMPLATE
      )
    ).toBe(true);
  });

  it("rejects an invented closing time", () => {
    expect(
      paraphraseIsSafe(
        "Poli Gigi tutup hari Sabtu. Jadwal berikutnya Rabu pukul 17.00 WITA.",
        CLOSED_TEMPLATE
      )
    ).toBe(false);
  });

  it("rejects a day the template never mentioned", () => {
    expect(
      paraphraseIsSafe(
        "Poli Gigi tutup hari Sabtu, buka lagi hari Kamis 16.30 WITA.",
        CLOSED_TEMPLATE
      )
    ).toBe(false);
  });

  it("rejects a rewrite that changes which poli a schedule belongs to", () => {
    expect(
      paraphraseIsSafe(
        "Poli Gigi tutup hari Sabtu. Poli Umum buka hari Rabu pukul 16.30–21.00 WITA.",
        CLOSED_TEMPLATE
      )
    ).toBe(false);
  });

  it("rejects a flipped polarity", () => {
    expect(
      paraphraseIsSafe("Poli Gigi buka hari Sabtu pukul 16.30–21.00 WITA.", CLOSED_TEMPLATE)
    ).toBe(false);
    expect(
      paraphraseIsSafe("Poli Umum tutup pukul 21.00 WITA.", OPEN_TEMPLATE)
    ).toBe(false);
  });

  it("accepts an open answer that still says it is open", () => {
    expect(
      paraphraseIsSafe(
        "Saat ini hari Rabu pukul 12.30 WITA, Poli Umum buka dari pukul 09.00 sampai 21.00 WITA.",
        OPEN_TEMPLATE
      )
    ).toBe(true);
  });

  it("rejects markdown, new medical advice, and stub-length text", () => {
    expect(
      paraphraseIsSafe("**Poli Gigi tutup** hari Sabtu, jadwal berikutnya Rabu 16.30–21.00.", CLOSED_TEMPLATE)
    ).toBe(false);
    expect(
      paraphraseIsSafe(
        "Poli Gigi tutup hari Sabtu. Silakan tanya obat di apotek terdekat.",
        CLOSED_TEMPLATE
      )
    ).toBe(false);
    expect(paraphraseIsSafe("Tutup.", CLOSED_TEMPLATE)).toBe(false);
  });
});

describe("normalizeParaphrase", () => {
  it("collapses to one plain paragraph", () => {
    expect(normalizeParaphrase("**Poli Gigi** tutup.\n\n- Jadwal Rabu 16.30")).toBe(
      "Poli Gigi tutup. Jadwal Rabu 16.30"
    );
  });
});

describe("paraphraseAnswer", () => {
  it("returns disabled without a key and never calls the model", async () => {
    const chatFn = vi.fn();
    const outcome = await paraphraseAnswer(
      { template: CLOSED_TEMPLATE, pack: "PACK" },
      { env: {}, chat: chatFn }
    );
    expect(outcome).toMatchObject({ status: "disabled" });
    expect(chatFn).not.toHaveBeenCalled();
  });

  it("returns the normalized text when the gate accepts it", async () => {
    const chatFn = vi.fn(async () =>
      result("**Poli Gigi tutup** hari Sabtu. Jadwal berikutnya Rabu 16.30–21.00 WITA.")
    );
    const outcome = await paraphraseAnswer(
      { template: CLOSED_TEMPLATE, pack: "PACK" },
      { env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, chat: chatFn }
    );
    expect(outcome.status).toBe("ok");
    expect(outcome.text).toBe(
      "Poli Gigi tutup hari Sabtu. Jadwal berikutnya Rabu 16.30–21.00 WITA."
    );
    expect(outcome.model).toBe("test/model");
  });

  it("rejects text that breaks the facts", async () => {
    const chatFn = vi.fn(async () =>
      result("Poli Gigi buka hari Sabtu mulai pukul 17.00 WITA.")
    );
    const outcome = await paraphraseAnswer(
      { template: CLOSED_TEMPLATE, pack: "PACK" },
      { env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, chat: chatFn }
    );
    expect(outcome.status).toBe("rejected:validation");
    expect(outcome.text).toBeUndefined();
  });

  it("maps provider failures to error:<code> instead of throwing", async () => {
    const chatFn = vi.fn(async () => {
      throw new OpenRouterError("timeout", "too slow");
    });
    const outcome = await paraphraseAnswer(
      { template: CLOSED_TEMPLATE, pack: "PACK" },
      { env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, chat: chatFn }
    );
    expect(outcome.status).toBe("error:timeout");
    expect(outcome.text).toBeUndefined();
  });
});

describe("paraphraseWithBudget", () => {
  const request = { template: CLOSED_TEMPLATE, pack: "PACK" };
  const safeText = "Poli Gigi tutup hari Sabtu, jadwal berikutnya Rabu 16.30–21.00 WITA.";
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  it("uses a fast answer inline and never calls onLate", async () => {
    const onLate = vi.fn();
    const outcome = await paraphraseWithBudget(request, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      chat: vi.fn(async () => result(safeText)),
      budgetMs: 500,
      onLate,
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.text).toBe(safeText);
    expect(onLate).not.toHaveBeenCalled();
  });

  it("defers a slow answer and hands it to onLate for cache warm-up", async () => {
    const onLate = vi.fn();
    const outcome = await paraphraseWithBudget(request, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      chat: vi.fn(async () => {
        await sleep(60);
        return result(safeText);
      }),
      budgetMs: 10,
      onLate,
    });
    expect(outcome.status).toBe("deferred");
    expect(outcome.text).toBeUndefined();

    await sleep(120);
    expect(onLate).toHaveBeenCalledTimes(1);
    expect(onLate.mock.calls[0][0]).toMatchObject({ status: "ok", text: safeText });
  });

  it("returns immediately when the layer is disabled", async () => {
    const chatFn = vi.fn();
    const outcome = await paraphraseWithBudget(request, { env: {}, chat: chatFn, budgetMs: 500 });
    expect(outcome.status).toBe("disabled");
    expect(chatFn).not.toHaveBeenCalled();
  });
});

describe("model fallback chain", () => {
  const request = { template: CLOSED_TEMPLATE, pack: "PACK" };
  const safeText = "Poli Gigi tutup hari Sabtu, jadwal berikutnya Rabu 16.30–21.00 WITA.";

  it("moves to the next model on a retryable provider error", async () => {
    const calls: string[] = [];
    const chatFn = vi.fn(async (params: { model?: string }) => {
      calls.push(params.model ?? "env-default");
      if (params.model === "first:free") throw new OpenRouterError("rate_limit", "429");
      return result(safeText);
    });

    const outcome = await paraphraseAnswer(request, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      chat: chatFn as never,
      models: ["first:free", "second:free"],
    });

    expect(calls).toEqual(["first:free", "second:free"]);
    expect(outcome.status).toBe("ok");
    expect(outcome.model).toBe("test/model");
  });

  it("stops on a non-retryable error instead of burning the daily quota", async () => {
    const chatFn = vi.fn(async () => {
      throw new OpenRouterError("auth", "401");
    });

    const outcome = await paraphraseAnswer(request, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      chat: chatFn as never,
      models: ["first:free", "second:free"],
    });

    expect(chatFn).toHaveBeenCalledTimes(1);
    expect(outcome.status).toBe("error:auth");
  });

  it("reports the last retryable failure when every model fails", async () => {
    const chatFn = vi.fn(async () => {
      throw new OpenRouterError("bad_response", "empty completion");
    });

    const outcome = await paraphraseAnswer(request, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      chat: chatFn as never,
      models: ["first:free", "second:free"],
    });

    expect(chatFn).toHaveBeenCalledTimes(2);
    expect(outcome.status).toBe("error:bad_response");
  });
});
