/**
 * SIPOLI assistant router.
 *
 * Deterministic schedule answers computed from shared/assistant/engine.ts —
 * no LLM call, no database read, so it keeps working when either is down.
 * A future paraphrase layer must run its output through validateAgainstPack().
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  answerQuestion,
  FAQ_QUESTIONS,
  openPoli,
  witaClock,
} from "@shared/assistant/engine";
import { getClientIp } from "../appointmentRequest";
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
      return answerQuestion(input.question, new Date());
    }),
});