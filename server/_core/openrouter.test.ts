import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_OPENROUTER_MODEL,
  OpenRouterError,
  chat,
  isOpenRouterConfigured,
  mapOpenRouterError,
  resolveModel,
} from "./openrouter";

describe("resolveModel", () => {
  it("defaults to the free nemotron slug", () => {
    expect(resolveModel({})).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(DEFAULT_OPENROUTER_MODEL.endsWith(":free")).toBe(true);
  });

  it("honours OPENROUTER_MODEL", () => {
    expect(resolveModel({ OPENROUTER_MODEL: " google/gemma-4-27b:free " })).toBe(
      "google/gemma-4-27b:free"
    );
  });
});

describe("chat", () => {
  const messages = [{ role: "user" as const, content: "halo" }];

  it("fails fast without a key and never calls the network", async () => {
    const create = vi.fn();
    await expect(
      chat(
        { messages },
        {
          env: {},
          client: { chat: { completions: { create } } } as never,
        }
      )
    ).rejects.toMatchObject({ code: "missing_key" });
    expect(create).not.toHaveBeenCalled();
  });

  it("returns text, model and usage on success", async () => {
    const create = vi.fn().mockResolvedValue({
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      choices: [{ message: { content: "  Klinik buka pukul 09.00.  " } }],
      usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
    });

    const result = await chat(
      { messages },
      {
        env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
        client: { chat: { completions: { create } } } as never,
      }
    );

    expect(result.text).toBe("Klinik buka pukul 09.00.");
    expect(result.model).toBe("nvidia/nemotron-3-ultra-550b-a55b:free");
    expect(result.usage).toEqual({
      promptTokens: 12,
      completionTokens: 8,
      totalTokens: 20,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: DEFAULT_OPENROUTER_MODEL,
        messages,
      }),
      undefined
    );
  });

  it("rejects an empty completion as bad_response", async () => {
    const create = vi.fn().mockResolvedValue({
      model: "x",
      choices: [{ message: { content: "   " } }],
      usage: null,
    });
    await expect(
      chat(
        { messages },
        {
          env: { OPENROUTER_API_KEY: "k" },
          client: { chat: { completions: { create } } } as never,
        }
      )
    ).rejects.toMatchObject({ code: "bad_response" });
  });

  it("wraps SDK failures through the error mapper", async () => {
    const create = vi.fn().mockRejectedValue(
      Object.assign(new Error("Too many requests"), {
        status: 429,
        name: "RateLimitError",
      })
    );
    await expect(
      chat(
        { messages },
        {
          env: { OPENROUTER_API_KEY: "k" },
          client: { chat: { completions: { create } } } as never,
        }
      )
    ).rejects.toMatchObject({ code: "rate_limit", retryable: true });
  });
});

describe("mapOpenRouterError", () => {
  const withStatus = (status: number, message = "nope") =>
    Object.assign(new Error(message), { status, name: "APIError" });

  it.each([
    [401, "auth", false],
    [402, "credits", false],
    [403, "auth", false],
    [429, "rate_limit", true],
    [500, "unavailable", true],
    [503, "unavailable", true],
  ])("maps HTTP %s to %s", (status, code, retryable) => {
    const mapped = mapOpenRouterError(withStatus(status));
    expect(mapped).toBeInstanceOf(OpenRouterError);
    expect(mapped.code).toBe(code);
    expect(mapped.retryable).toBe(retryable);
    expect(mapped.status).toBe(status);
  });

  it("maps connection timeouts", () => {
    const mapped = mapOpenRouterError(
      Object.assign(new Error("Request timed out."), {
        name: "APIConnectionTimeoutError",
      })
    );
    expect(mapped.code).toBe("timeout");
    expect(mapped.retryable).toBe(true);
  });

  it("passes OpenRouterError through unchanged", () => {
    const original = new OpenRouterError("bad_response", "empty");
    expect(mapOpenRouterError(original)).toBe(original);
  });

  it("never leaks the API key in the message", () => {
    const mapped = mapOpenRouterError(withStatus(401, "invalid api key sk-or-v1-secret"));
    expect(mapped.message).not.toContain("sk-or-v1-secret");
  });
});

describe("isOpenRouterConfigured", () => {
  it("reflects the environment", async () => {
    const previous = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "";
    expect(await isOpenRouterConfigured()).toBe(false);
    process.env.OPENROUTER_API_KEY = "sk-or-v1-test";
    expect(await isOpenRouterConfigured()).toBe(true);
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  });
});
