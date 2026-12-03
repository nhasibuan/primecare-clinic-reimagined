/**
 * Isolates one semantic lookup with the real Redis + real embeddings.
 *   npx tsx scripts/semanticLookupProbe.ts "question"
 */
import "dotenv/config";
import { answerQuestion } from "../shared/assistant/engine";
import { semanticLookup, similarityThreshold, templateHash } from "../server/semanticCache";

const question = process.argv[2] ?? "Gigi buka hari Sabtu?";
const template = answerQuestion(question, new Date()).answer;

console.log("question:", question);
console.log("template:", template);
console.log("templateHash:", templateHash(template));
console.log("threshold:", similarityThreshold());

const started = Date.now();
const result = await semanticLookup(question, template);
console.log(`elapsed=${Date.now() - started}ms embedding=${result.embedding ? "yes" : "no"}`);
console.log("hit:", result.hit);
process.exit(0);
