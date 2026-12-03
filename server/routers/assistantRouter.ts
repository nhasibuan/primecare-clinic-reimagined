/**
 * SIPOLI assistant router.
 *
 * Deterministic schedule answers computed from shared/assistant/engine.ts —
 * no LLM call, no database read, so it keeps working when either is down.
 * A future paraphrase layer must run its output through validateAgainstPack().
 *
 * Redis (REDIS_URL, optional) adds a shared exact-answer cache, a bounded ask
 * log, and a warmed knowledge pack — see server/cagCache.ts. Every cache call
 * fails open to the engine, so answers are identical with or without it.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  answerQuestion,
  buildKnowledgePack,
  FAQ_QUESTIONS,
  openPoli,
  witaClock,
  type AssistantAnswer,
} from "@shared/assistant/engine";
import { getClientIp } from "../appointmentRequest";
import { resolveModel } from "../_core/openrouter";
import { resolveModelChain, warmFreeModelCatalog } from "../_core/openrouterCatalog";
import { semanticLookup, semanticStore } from "../semanticCache";
import {
  PARAPHRASE_INTENTS,
  isParaphraseEnabled,
  paraphraseWithBudget,
  type ParaphraseStatus,
} from "../assistantParaphrase";
import {
  ANSWER_RETRY_TTL_S,
  ANSWER_TTL_S,
  answerKey,
  getCachedAnswer,
  readPackVersion,
  readThroughKnowledgePack,
  recordAsk,
  setCachedAnswer,
} from "../cagCache";
import { createRateLimiter } from "../rateLimiterFactory";
import { publicProcedure, router } from "../_core/trpc";

/** 30 questions per minute per IP — CPU-only answers, generous but bounded. */
const askLimiter = createRateLimiter(
  { maxRequests: 30, windowMs: 60_000 },
  "assistant:ask"
);

export const assistantRouter = router({
  /** Today's open poli + FAQ chips for the first render. */
  snapshot: publicProcedure.query(() => {
    const now = new Date();
    const clock = witaClock(now);
    // Warm the shared knowledge pack for the (future) paraphrase layer. The
    // deterministic path never reads it, so this is fire-and-forget.
    void readPackVersion().then(version =>
      readThroughKnowledgePack(version, clock.iso, () =>
        buildKnowledgePack(now)
      )
    );
    return {
      dayName: clock.dayName,
      dateIso: clock.iso,
      time: `${String(clock.hour).padStart(2, "0")}.${String(clock.minute).padStart(2, "0")}`,
      open: openPoli(now).map(status => ({
        poli: status.poli,
        doctor: status.doctor,
        start: status.start,
        end: status.end,
      })),
      faq: [...FAQ_QUESTIONS],
    };
  }),

  /** Answer a schedule question. Deterministic; safe to expose publicly. */
  ask: publicProcedure
    .input(z.object({ question: z.string().trim().min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const limit = await askLimiter.attempt(
        `assistant:${getClientIp(ctx.req)}`
      );
      if (!limit.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Terlalu banyak pertanyaan. Coba lagi sebentar lagi.",
        });
      }

      const startedAt = Date.now();
      const now = new Date();
      const clock = witaClock(now);
      // Keyed by pack epoch + WITA date: a schedule edit or midnight makes old
      // answers unreachable without scanning or deleting keys.
      const version = await readPackVersion();
      const key = answerKey(version, clock.iso, input.question);

      const cached = await getCachedAnswer(key);
      if (cached) {
        void recordAsk({
          day: clock.iso,
          intent: cached.intent,
          cached: true,
          llm: cached.llm ?? "unknown",
          latencyMs: Date.now() - startedAt,
        });
        // Only answerQuestion() writes this slot and it always stores an
        // AssistantIntent; the cache keeps it as a plain string.
        const intent = cached.intent as AssistantAnswer["intent"];
        return {
          answer: cached.answer,
          intent,
          llm: cached.llm ?? "unknown",
          model: cached.model ?? null,
          cached: true,
        };
      }

      const answer = answerQuestion(input.question, now);

      // Semantic layer: reuse the answer already given to a near-duplicate
      // question. The stored template hash must match this question's
      // deterministic answer, so a vector hit can never change the facts.
      const semantic = await semanticLookup(input.question, answer.answer);
      if (semantic.hit) {
        const payload = {
          answer: semantic.hit.answer,
          intent: answer.intent,
          llm: "semantic",
          model: null,
        };
        // Pin it to this wording too: the next identical ask skips Redis KNN.
        void setCachedAnswer(key, payload);
        void recordAsk({
          day: clock.iso,
          intent: answer.intent,
          cached: false,
          llm: "semantic",
          latencyMs: Date.now() - startedAt,
        });
        return { ...payload, cached: false };
      }

      // Optional paraphrase: only for schedule intents, only when a key is
      // present, and only if it survives paraphraseIsSafe(). Anything else
      // falls back to `answer.answer` — the deterministic template.
      let llm: ParaphraseStatus = "skipped:intent";
      let text = answer.answer;
      let model: string | null = null;
      if (isParaphraseEnabled() && PARAPHRASE_INTENTS.has(answer.intent)) {
        // Keeps the catalog fresh in the background; no-op after the first call.
        warmFreeModelCatalog();
        const pack = await readThroughKnowledgePack(version, clock.iso, () =>
          buildKnowledgePack(now)
        );
        const outcome = await paraphraseWithBudget(
          { question: input.question, template: answer.answer, pack },
          {
            // Free tier: 5–8 s latency, empty completions, and 429s. The chain
            // walks the `:free` catalog (context high→low) on retryable errors
            // and ends at `openrouter/free`.
            models: resolveModelChain(resolveModel(), {
              fallbackOverride: process.env.OPENROUTER_FALLBACK_MODELS,
            }),
            // A model answer that lands after the inline budget is not wasted:
            // cache it so the next patient asking the same thing gets it
            // immediately instead of waiting on the model.
            onLate: late => {
              if (late.status === "ok" && late.text) {
                void setCachedAnswer(
                  key,
                  {
                    answer: late.text,
                    intent: answer.intent,
                    llm: "ok",
                    model: late.model ?? null,
                  },
                  ANSWER_TTL_S
                );
                void semanticStore(
                  input.question,
                  answer.answer,
                  late.text,
                  answer.intent,
                  semantic.embedding
                );
              }
            },
          }
        );
        llm = outcome.status;
        model = outcome.model ?? null;
        if (outcome.text) text = outcome.text;
      }

      const payload = { answer: text, intent: answer.intent, llm, model };
      // A paraphrased answer is durable for 6 h; a fallback is retried in a
      // minute so one slow/failed model call does not pin the template all day.
      void setCachedAnswer(key, payload, llm === "ok" ? ANSWER_TTL_S : ANSWER_RETRY_TTL_S);
      // Vector entry for near-duplicate questions phrased differently. Only a
      // paraphrased answer is worth reusing; the template is already served by
      // the exact key and by the engine itself.
      if (llm === "ok") {
        void semanticStore(input.question, answer.answer, text, answer.intent, semantic.embedding);
      }
      void recordAsk({
        day: clock.iso,
        intent: answer.intent,
        cached: false,
        llm,
        latencyMs: Date.now() - startedAt,
      });
      return { ...payload, cached: false };
    }),
});