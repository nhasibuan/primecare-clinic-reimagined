import { describe, expect, it } from "vitest";

import { classifyAuditResult } from "../scripts/auditClassifier.mjs";

describe("classifyAuditResult", () => {
  it("fails on high and critical advisories", () => {
    expect(
      classifyAuditResult({
        exitCode: 1,
        stdout: JSON.stringify({
          advisories: {
            "123": {
              severity: "high",
              module_name: "mysql2",
              github_advisory_id: "GHSA-f763-mv98-7rv9",
            },
          },
        }),
      })
    ).toMatchObject({ status: "AUDIT_FINDINGS" });
  });

  it("classifies registry retirement as degraded rather than as a finding", () => {
    expect(
      classifyAuditResult({
        exitCode: 1,
        stderr: "ERR_PNPM_AUDIT_BAD_RESPONSE: HTTP 410",
      })
    ).toEqual({ status: "AUDIT_INFRA_ERROR", findings: [] });
  });

  it("classifies registry transport failures as degraded", () => {
    expect(
      classifyAuditResult({
        exitCode: 1,
        stderr: "ERR_PNPM_META_FETCH_FAIL: ECONNRESET",
      })
    ).toEqual({ status: "AUDIT_INFRA_ERROR", findings: [] });
  });

  it("reports a clean successful response", () => {
    expect(
      classifyAuditResult({
        exitCode: 0,
        stdout: JSON.stringify({
          advisories: {},
          metadata: { vulnerabilities: { high: 0, critical: 0 } },
        }),
      })
    ).toEqual({ status: "AUDIT_CLEAN", findings: [] });
  });

  it("fails closed for unclassified command errors", () => {
    expect(
      classifyAuditResult({
        exitCode: 1,
        stderr: "Unexpected audit output",
      })
    ).toEqual({ status: "AUDIT_ERROR", findings: [] });
  });
});
