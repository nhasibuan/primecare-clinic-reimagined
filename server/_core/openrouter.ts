import OpenAI from "openai";

/**
 * OpenRouter integration (OpenAI-compatible API).
 *
 * Uses the official `openai` SDK pointed at https://openrouter.ai/api/v1 —
 * OpenRouter's documented drop-in path for TypeScript. The API key is read
 * from OPENROUTER_API_KEY at call time and is never logged or persisted.
 *
 * Free models are addressed by their `:free` slug (OPENROUTER_MODEL), so a
 * missing/expired key fails fast instead of silently billing a paid model.
 */

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_OPENROUTER_MODEL =
  "nvidia/nemotron-3-ultra-550b-a55b:free";

export type OpenRouterErrorCode =
  | "missing_key"
  | "auth"
  | "credits"
  | "rate_limit"
  | "unavailable"
  | "timeout"
  | "bad_response"
  | "request";

export class OpenRouterError extends Error {
  readonly code: OpenRouterErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: OpenRouterErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, { cause: options.cause });
    this.name = "OpenRouterError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export type ChatRole = "system" | "user" | "assistant";

export type ChatMessage = { role: ChatRole; content: string };

export type ChatParams = {
  messages: ChatMessage[];
  /** Defaults to OPENROUTER_MODEL, then DEFAULT_OPENROUTER_MODEL. */
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /** Per-request timeout; the SDK is built for slow free-tier queues. */
  timeoutMs?: number;
  /** Per-request retry override; request-path callers pass 0 to bound latency. */
  maxRetries?: number;
};

export type ChatUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type ChatResult = {
  text: string;
  model: string;
  usage: ChatUsage | null;
  latencyMs: number;
};

export type ChatDeps = {
  /** Test seam: supply a stub instead of the network client. */
  client?: Pick<OpenAI, "chat">;
  env?: NodeJS.ProcessEnv;
};

let cachedClient: { key: string; client: OpenAI } | null = null;

export function resolveModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
}

function requireApiKey(env: NodeJS.ProcessEnv): string {
  const key = env.OPENROUTER_API_KEY?.trim();
  if (!key) {
    throw new OpenRouterError(
      "missing_key",
      "OPENROUTER_API_KEY belum diset. Buat key di https://openrouter.ai/keys lalu tambahkan ke environment (jangan commit)."
    );
  }
  return key;
}

function getClient(key: string): OpenAI {
  if (cachedClient?.key === key) return cachedClient.client;
  const client = new OpenAI({
    apiKey: key,
    baseURL: OPENROUTER_BASE_URL,
    // Free-tier queues can be slow; the SDK retries 408/429/5xx with backoff.
    timeout: 30_000,
    maxRetries: 2,
    defaultHeaders: {
      "HTTP-Referer":
        process.env.APP_PUBLIC_URL?.trim() || "https://berkatinsani.id",
      "X-OpenRouter-Title": "PrimeCare - Klinik Berkat Insani",
    },
  });
  cachedClient = { key, client };
  return client;
}

type ApiErrorLike = {
  status?: number;
  name?: string;
  message?: string;
};

/** Map SDK/network failures onto stable, actionable error codes. */
export function mapOpenRouterError(error: unknown): OpenRouterError {
  if (error instanceof OpenRouterError) return error;

  const err = (error ?? {}) as ApiErrorLike;
  const status = typeof err.status === "number" ? err.status : undefined;
  const detail = err.message?.trim() || "tanpa detail";

  if (
    err.name === "APIConnectionTimeoutError" ||
    err.name === "TimeoutError" ||
    /timed out|timeout/i.test(detail)
  ) {
    return new OpenRouterError(
      "timeout",
      `OpenRouter tidak merespons tepat waktu (${detail}). Coba lagi.`,
      { status, retryable: true, cause: error }
    );
  }
  if (status === 401 || status === 403) {
    return new OpenRouterError(
      "auth",
      "OPENROUTER_API_KEY ditolak OpenRouter (401/403). Periksa key di https://openrouter.ai/keys.",
      { status, cause: error }
    );
  }
  if (status === 402) {
    return new OpenRouterError(
      "credits",
      "Kredit OpenRouter habis (402). Model :free tetap butuh kredit/limit akun.",
      { status, cause: error }
    );
  }
  if (status === 429) {
    return new OpenRouterError(
      "rate_limit",
      "Rate limit OpenRouter tercapai (429). Tunggu sebentar lalu coba lagi.",
      { status, retryable: true, cause: error }
    );
  }
  if (status !== undefined && status >= 500) {
    return new OpenRouterError(
      "unavailable",
      `OpenRouter sedang bermasalah (${status}). Coba lagi nanti.`,
      { status, retryable: true, cause: error }
    );
  }
  if (err.name === "APIConnectionError" || err.name === "TypeError") {
    return new OpenRouterError(
      "unavailable",
      `Tidak bisa menghubungi OpenRouter (${detail}). Periksa koneksi jaringan.`,
      { retryable: true, cause: error }
    );
  }
  return new OpenRouterError(
    "request",
    `Permintaan OpenRouter gagal: ${detail}`,
    { status, cause: error }
  );
}

/**
 * One chat completion against OpenRouter.
 *
 * @throws OpenRouterError with a stable `code` for every failure mode.
 */
export async function chat(
  params: ChatParams,
  deps: ChatDeps = {}
): Promise<ChatResult> {
  const env = deps.env ?? process.env;
  const apiKey = requireApiKey(env);
  const client = deps.client ?? getClient(apiKey);
  const model = params.model?.trim() || resolveModel(env);
  const startedAt = Date.now();
  const requestOptions: { timeout?: number; maxRetries?: number } = {};
  if (params.timeoutMs !== undefined) requestOptions.timeout = params.timeoutMs;
  if (params.maxRetries !== undefined) requestOptions.maxRetries = params.maxRetries;

  try {
    const completion = await client.chat.completions.create(
      {
        model,
        messages: params.messages,
        ...(params.maxTokens !== undefined
          ? { max_tokens: params.maxTokens }
          : {}),
        ...(params.temperature !== undefined
          ? { temperature: params.temperature }
          : {}),
      },
      Object.keys(requestOptions).length > 0 ? requestOptions : undefined
    );

    const choice = completion.choices?.[0];
    const text = choice?.message?.content;
    if (typeof text !== "string" || text.trim() === "") {
      throw new OpenRouterError(
        "bad_response",
        "OpenRouter mengembalikan respons tanpa teks (cek slug model atau filter penyedia)."
      );
    }

    const usage = completion.usage;
    return {
      text: text.trim(),
      model: completion.model || model,
      usage: usage
        ? {
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            totalTokens: usage.total_tokens ?? 0,
          }
        : null,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    throw mapOpenRouterError(error);
  }
}

/** Cheap readiness probe for /healthz-style checks; never throws. */
export async function isOpenRouterConfigured(): Promise<boolean> {
  return Boolean(process.env.OPENROUTER_API_KEY?.trim());
}
