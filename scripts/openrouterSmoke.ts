/**
 * End-to-end OpenRouter smoke test.
 *
 *   pnpm openrouter:smoke
 *   pnpm openrouter:smoke "Jelaskan jadwal Poli Gigi dalam satu kalimat"
 *
 * Requires OPENROUTER_API_KEY in the environment (or .env loaded by the
 * caller). Exits non-zero on any failure so CI can gate on it.
 */
import {
  DEFAULT_OPENROUTER_MODEL,
  OpenRouterError,
  chat,
  resolveModel,
} from "../server/_core/openrouter";

const prompt =
  process.argv.slice(2).join(" ").trim() ||
  "Balas dalam satu kalimat: apa fungsi asisten jadwal di Klinik Berkat Insani?";

async function main(): Promise<void> {
  if (!process.env.OPENROUTER_API_KEY?.trim()) {
    console.error(
      "[openrouter] OPENROUTER_API_KEY belum diset.\n" +
        "  1. Buat key di https://openrouter.ai/keys\n" +
        "  2. export OPENROUTER_API_KEY=sk-or-v1-...\n" +
        "  3. jalankan lagi: pnpm openrouter:smoke"
    );
    process.exitCode = 2;
    return;
  }

  const model = resolveModel();
  console.log(`[openrouter] model: ${model}`);
  console.log(`[openrouter] prompt: ${prompt}`);

  try {
    const result = await chat({
      messages: [
        {
          role: "system",
          content:
            "Anda asisten administrasi Klinik Berkat Insani. Jawab singkat, bahasa Indonesia, tanpa saran medis.",
        },
        { role: "user", content: prompt },
      ],
      model,
      maxTokens: 200,
      temperature: 0.2,
      timeoutMs: 60_000,
    });

    console.log(`[openrouter] model menjawab: ${result.model}`);
    console.log(
      `[openrouter] latensi: ${result.latencyMs} ms · token: ${
        result.usage
          ? `${result.usage.promptTokens} prompt + ${result.usage.completionTokens} completion = ${result.usage.totalTokens}`
          : "tidak dilaporkan"
      }`
    );
    console.log("--- jawaban ---");
    console.log(result.text);
    if (result.model !== model) {
      console.warn(
        `[openrouter] catatan: diminta ${model}, dilayani ${result.model}`
      );
    }
    if (model !== DEFAULT_OPENROUTER_MODEL) {
      console.log(`[openrouter] default bebas biaya: ${DEFAULT_OPENROUTER_MODEL}`);
    }
  } catch (error) {
    if (error instanceof OpenRouterError) {
      console.error(`[openrouter] GAGAL (${error.code}): ${error.message}`);
      if (error.retryable) {
        console.error("[openrouter] error ini bisa dicoba ulang.");
      }
      process.exitCode = 1;
      return;
    }
    console.error("[openrouter] GAGAL tak terduga:", error);
    process.exitCode = 1;
  }
}

void main();
