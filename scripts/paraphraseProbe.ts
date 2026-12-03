/**
 * Model comparison for the paraphrase layer: latency + whether the answer
 * survives the fact gate. Run with `OPENROUTER_API_KEY` set (`.env`).
 *
 *   npx tsx scripts/paraphraseProbe.ts
 */
import "dotenv/config";
import { chat, resolveModel } from "../server/_core/openrouter";
import { answerQuestion, buildKnowledgePack } from "../shared/assistant/engine";
import { paraphraseIsSafe } from "../server/assistantParaphrase";

const models = [
  "liquid/lfm-3-1.7b:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3.5-lightning:free",
  "google/gemma-4-31b-it:free",
  resolveModel(),
];

const now = new Date();
const question = "Gigi buka hari Sabtu?";
const template = answerQuestion(question, now);
const pack = buildKnowledgePack(now);
const messages = [
  {
    role: "system" as const,
    content: [
      pack,
      "Tugas: ubah 'Jawaban acuan' menjadi SATU paragraf bahasa Indonesia yang ramah dan singkat.",
      "Jangan mengubah fakta, hari, jam, atau nama poli. Jangan menambah saran medis.",
      "Tanpa markdown, tanpa bullet, tanpa tanda bintang, maksimal 60 kata.",
    ].join("\n"),
  },
  {
    role: "user" as const,
    content: `Pertanyaan pasien: ${question}\nJawaban acuan: ${template.answer}`,
  },
];

console.log("template:", template.answer);
for (const model of models) {
  const started = Date.now();
  try {
    const result = await chat({
      model,
      messages,
      maxTokens: 400,
      temperature: 0.2,
      timeoutMs: 20_000,
      maxRetries: 0,
    });
    console.log(
      `\n${model}\n  ${Date.now() - started}ms · ${result.usage?.completionTokens ?? "?"} completion tokens · safe=${paraphraseIsSafe(result.text, template.answer)}\n  ${result.text}`
    );
  } catch (error) {
    const code = (error as { code?: string }).code ?? "unknown";
    console.log(`\n${model}\n  ${Date.now() - started}ms · ERROR ${code}`);
  }
}
process.exit(0);
