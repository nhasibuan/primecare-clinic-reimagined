/**
 * Exercised proof for the model fallback chain: give it a primary that is
 * expected to fail (e.g. a slug that is currently rate limited) followed by a
 * working model, and show which one actually answered.
 *
 *   npx tsx scripts/paraphraseChainProbe.ts google/gemma-4-31b-it:free nvidia/nemotron-3-ultra-550b-a55b:free
 */
import "dotenv/config";
import { answerQuestion, buildKnowledgePack } from "../shared/assistant/engine";
import { paraphraseAnswer } from "../server/assistantParaphrase";

const models = process.argv.slice(2);
if (models.length === 0) {
  console.error("usage: tsx scripts/paraphraseChainProbe.ts <model> [fallback...]");
  process.exit(2);
}

const now = new Date();
const question = "Gigi buka hari Sabtu?";
const answer = answerQuestion(question, now);
const pack = buildKnowledgePack(now);

console.log("chain:", models.join(" → "));
console.log("template:", answer.answer);

const started = Date.now();
const outcome = await paraphraseAnswer(
  { question, template: answer.answer, pack, timeoutMs: 15_000 },
  { models }
);
console.log(`result: ${Date.now() - started}ms`, JSON.stringify(outcome, null, 2));
process.exit(0);
