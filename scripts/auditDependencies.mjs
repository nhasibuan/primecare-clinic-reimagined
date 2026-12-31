import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

import { classifyAuditResult } from "./auditClassifier.mjs";

const result = spawnSync(
  "pnpm",
  ["audit", "--prod", "--audit-level=high", "--json"],
  { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }
);
const classification = classifyAuditResult({
  exitCode: result.status,
  stdout: result.stdout ?? "",
  stderr: result.stderr ?? "",
  error: result.error,
});

console.log(classification.status);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `status=${classification.status}\n`
  );
}

if (classification.status === "AUDIT_FINDINGS") {
  for (const advisory of classification.findings) {
    console.error(
      `${advisory.severity}: ${advisory.module_name ?? "dependency"} ` +
        `(${advisory.github_advisory_id ?? "advisory ID unavailable"})`
    );
  }
  process.exitCode = 1;
} else if (classification.status === "AUDIT_INFRA_ERROR") {
  console.warn(
    "::warning::Dependency audit could not reach a usable registry endpoint. " +
      "The native audit is degraded; the independent OSV scan still runs."
  );
} else if (classification.status === "AUDIT_ERROR") {
  console.error(
    "Dependency audit failed without a recognized infrastructure error. " +
      "Failing closed; inspect the audit command output."
  );
  process.exitCode = 1;
}
