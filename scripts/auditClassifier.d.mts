export type AuditClassification = {
  status:
    | "AUDIT_CLEAN"
    | "AUDIT_FINDINGS"
    | "AUDIT_INFRA_ERROR"
    | "AUDIT_ERROR";
  findings: Array<{
    severity?: string;
    module_name?: string;
    github_advisory_id?: string;
  }>;
};

export function classifyAuditResult(result: {
  exitCode: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
}): AuditClassification;
