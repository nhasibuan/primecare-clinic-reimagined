/**
 * Optional LLM paraphrase layer for the SIPOLI assistant.
 *
 * The deterministic engine (`shared/assistant/engine.ts`) still computes the
 * answer; the model is only allowed to rewrite that sentence. This mirrors the
 * Cloudflare Worker in `/g/sipoli`: the paraphrase runs only for schedule
 * intents, and any candidate must pass a fact gate before it is displayed.
 * Every failure path (no key, kill switch, timeout, rate limit, rejected text)
 * returns no text, and the caller falls back to the template.
 *
 * Fact gate (`paraphraseIsSafe`), all of it derived from the template text:
 *   1. poli/day/time/number facts must appear in the same order as in the
 *      template, preserving their associations. This replaces the
 *      engine's `validateAgainstPack()` here: that guard only accepts clock
 *      times that exist in the schedule map, and PrimeCare's own `status`
 *      template legitimately contains the current time ("Sekarang 12.30"),
 *      which is not a schedule boundary. Subset-of-template is both stricter
 *      (nothing new can appear) and correct for that case;
 *   2. no added, omitted, or reordered day names;
 *   3. no flipped polarity (a "tutup" answer may not become "buka", and a
 *      "buka" answer must still say it opens);
 *   4. no medical/emergency vocabulary the template did not already use;
 *   5. one plain paragraph: no markdown, no bullets, bounded length.
 */

import {
  OpenRouterError,
  chat,
  type ChatDeps,
  type ChatParams,
  type ChatResult,
} from "./_core/openrouter";
import { POLI, type AssistantIntent } from "@shared/assistant/engine";

/** Intents where a paraphrase adds tone without touching the facts. */
export const PARAPHRASE_INTENTS: ReadonlySet<AssistantIntent> = new Set<AssistantIntent>([
  "status",
  "poli_status",
  "poli_week",
  "weekday_list",
  "day_list",
]);

/**
 * Request-path budget. Measured on the free nemotron tier: 4.8 s idle, 7.7 s
 * with the full pack prompt (reasoning tokens included), so the budget has to
 * cover the slow tail. The CAG cache is what keeps patients off this path:
 * repeats are served from Redis in ~1 ms.
 */
export const PARAPHRASE_TIMEOUT_MS = 8_000;

const DAY_NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const MEDICAL_TERMS =
  /dosis|resep|diagnos|antibiotik|\bobat\b|tablet|gejala|hasil usg|kehamilan/i;
const EMERGENCY_TERMS = /darurat|\bigd\b|\b119\b|nyeri dada|sesak|pingsan|kejang/i;
const MARKDOWN = /[*_#`|]|^\s*[-•]\s/m;

export type ParaphraseStatus =
  | "ok"
  | "disabled"
  | "deferred"
  | "skipped:intent"
  | "rejected:validation"
  | `error:${string}`;

export type ParaphraseOutcome = {
  status: ParaphraseStatus;
  /** Only set when `status === "ok"`. */
  text?: string;
  model?: string;
  latencyMs: number;
};

export type ParaphraseRequest = {
  /** Deterministic answer the model must preserve. */
  template: string;
  /** Knowledge pack from the engine (cached in Redis when REDIS_URL is set). */
  pack: string;
  timeoutMs?: number;
};

type ChatFn = (params: ChatParams, deps?: ChatDeps) => Promise<ChatResult>;

/** Provider failures worth another model; everything else ends the chain. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  "timeout",
  "rate_limit",
  "unavailable",
  "bad_response",
]);

/** Enabled when a key exists and the kill switch has not been thrown. */
export function isParaphraseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!env.OPENROUTER_API_KEY?.trim()) return false;
  const flag = env.ASSISTANT_PARAPHRASE?.trim().toLowerCase();
  return flag !== "off" && flag !== "0" && flag !== "false";
}

/** Collapses the model's output to one plain paragraph. */
export function normalizeParaphrase(text: string): string {
  return text
    .replace(/\r/g, "")
    .replace(/[*_`#|>]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function timeTokens(text: string): string[] {
  return (text.match(/\b\d{1,2}[.:]\d{2}\b/g) ?? []).map(token =>
    token.replace(":", ".").replace(/^(\d)\./, "0$1.")
  );
}

function numbers(text: string): string[] {
  return text.match(/\b\d+\b/g) ?? [];
}

function daysIn(text: string): string[] {
  return (text.match(new RegExp(`\\b(?:${DAY_NAMES.join("|")})\\b`, "gi")) ?? []).map(
    day => DAY_NAMES.find(name => name.toLowerCase() === day.toLowerCase())!
  );
}

function poliMentions(text: string): string[] {
  return POLI.flatMap(poli => {
    const matcher = new RegExp(poli.aliases.source, `${poli.aliases.flags}g`);
    return [...text.matchAll(matcher)].map(match => ({
      index: match.index ?? 0,
      name: poli.name,
    }));
  })
    .sort((a, b) => a.index - b.index)
    .map(match => match.name);
}

/**
 * True when `text` can be shown instead of `template` without changing facts.
 * Exported so the gate itself is testable independently of any model.
 */
export function paraphraseIsSafe(text: string, template: string): boolean {
  const candidate = text.trim();
  if (candidate.length < 12 || candidate.length > 320) return false;
  if (MARKDOWN.test(candidate)) return false;

  // Keep fact-bearing tokens in the same order so their poli/day/hour
  // associations cannot be reassigned by a rewrite.
  if (JSON.stringify(timeTokens(candidate)) !== JSON.stringify(timeTokens(template))) return false;
  if (JSON.stringify(numbers(candidate)) !== JSON.stringify(numbers(template))) return false;
  if (JSON.stringify(daysIn(candidate)) !== JSON.stringify(daysIn(template))) return false;
  if (JSON.stringify(poliMentions(candidate)) !== JSON.stringify(poliMentions(template))) return false;

  // 3. polarity must survive the rewrite ("tidak buka" counts as closed)
  const templateClosed = /\btutup\b|\btidak (?:buka|melayani)\b|\bbelum buka\b/i.test(template);
  const templateOpen = /\bbuka\b|\bmelayani\b/i.test(template);
  const candidateClosed = /\btutup\b|\btidak (?:buka|melayani)\b|\bbelum buka\b/i.test(candidate);
  const candidateOpen = /\bbuka\b|\bmelayani\b/i.test(candidate);
  if (templateClosed && !candidateClosed) return false;
  if (templateOpen && !templateClosed && !candidateOpen) return false;

  // 4. no new medical/emergency vocabulary
  if (MEDICAL_TERMS.test(candidate) && !MEDICAL_TERMS.test(template)) return false;
  if (EMERGENCY_TERMS.test(candidate) && !EMERGENCY_TERMS.test(template)) return false;

  return true;
}

/**
 * Rewrite `template` in friendlier Indonesian. The user question is not sent
 * to the provider. Never throws; returns a status
 * the caller records in `ask_log` and caches alongside the answer.
 */
export async function paraphraseAnswer(
  request: ParaphraseRequest,
  deps: { env?: NodeJS.ProcessEnv; chat?: ChatFn; models?: string[] } = {}
): Promise<ParaphraseOutcome> {
  const env = deps.env ?? process.env;
  const started = Date.now();
  if (!isParaphraseEnabled(env)) return { status: "disabled", latencyMs: 0 };

  const chatFn = deps.chat ?? chat;
  const timeoutMs = request.timeoutMs ?? PARAPHRASE_TIMEOUT_MS;
  const deadline = started + timeoutMs;
  // No chain supplied = a single attempt on the env-configured model.
  const chain: (string | undefined)[] = deps.models?.length ? deps.models : [undefined];

  let lastError: ParaphraseStatus = "error:unknown";
  for (const model of chain) {
    // Leave a little room to actually finish the request.
    if (deadline - Date.now() < 500) break;
    try {
      const result = await chatFn(
        {
          ...(model ? { model } : {}),
          messages: [
            {
              role: "system",
              content: [
                request.pack,
                "Tugas: ubah 'Jawaban acuan' menjadi SATU paragraf bahasa Indonesia yang ramah dan singkat.",
                "Jangan mengubah fakta, hari, jam, atau nama poli. Jangan menambah saran medis.",
                "Tanpa markdown, tanpa bullet, tanpa tanda bintang, maksimal 60 kata.",
              ].join("\n"),
            },
            {
              role: "user",
              content: `Jawaban acuan: ${request.template}`,
            },
          ],
          // Reasoning-capable free models spend the budget on hidden reasoning
          // and return empty content below ~400 tokens (measured: 180 → empty,
          // 500 → 260 completion tokens of prose).
          maxTokens: 400,
          temperature: 0.2,
          // Request path: no SDK retries, bounded by the remaining deadline.
          timeoutMs: Math.max(500, deadline - Date.now()),
          maxRetries: 0,
        },
        { env }
      );

      const text = normalizeParaphrase(result.text);
      if (!paraphraseIsSafe(text, request.template)) {
        // A fact violation is not a provider hiccup: another model would just
        // burn more of the free-tier quota, so stop and show the template.
        return { status: "rejected:validation", model: result.model, latencyMs: Date.now() - started };
      }
      return { status: "ok", text, model: result.model, latencyMs: Date.now() - started };
    } catch (error) {
      const code = error instanceof OpenRouterError ? error.code : "unknown";
      lastError = `error:${code}`;
      if (!RETRYABLE_CODES.has(code)) break;
    }
  }
  return { status: lastError, latencyMs: Date.now() - started };
}

/**
 * Budget for the inline attempt. The free tier answers in 2–8 s, so waiting for
 * it would stall a chat reply; past this budget the request keeps the
 * deterministic template and the model call finishes in the background.
 */
export const PARAPHRASE_INLINE_BUDGET_MS = 4_000;

/**
 * Wait at most `budgetMs` for the paraphrase. A late answer is handed to
 * `onLate` (the router caches it for the next patient asking the same thing)
 * and the caller gets `deferred`, which means "show the template now".
 *
 * The model call is never cancelled: `paraphraseAnswer` already has its own
 * timeout, so the late promise always settles and never rejects.
 */
export async function paraphraseWithBudget(
  request: ParaphraseRequest,
  deps: {
    env?: NodeJS.ProcessEnv;
    chat?: ChatFn;
    /** Model chain to try in order; defaults to the env-configured model. */
    models?: string[];
    budgetMs?: number;
    onLate?: (outcome: ParaphraseOutcome) => void;
  } = {}
): Promise<ParaphraseOutcome> {
  const budgetMs = deps.budgetMs ?? PARAPHRASE_INLINE_BUDGET_MS;
  const pending = paraphraseAnswer(request, deps);

  const timeout = new Promise<null>(resolve => {
    const timer = setTimeout(() => resolve(null), budgetMs);
    // Don't keep the process alive just for the race.
    if (typeof timer.unref === "function") timer.unref();
  });

  const immediate = await Promise.race([pending, timeout]);
  if (immediate) return immediate;

  void pending.then(outcome => {
    try {
      deps.onLate?.(outcome);
    } catch {
      /* a broken warm-up hook must not surface */
    }
  });
  return { status: "deferred", latencyMs: budgetMs };
}
