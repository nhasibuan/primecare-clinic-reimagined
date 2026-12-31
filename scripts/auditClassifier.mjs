const INFRASTRUCTURE_ERROR =
  /ERR_PNPM_(?:AUDIT_BAD_RESPONSE|META_FETCH_FAIL|FETCH_[A-Z_]+)|ECONNRESET|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|socket hang up|fetch failed|network error|(?:registry|audit endpoint).*(?:unavailable|error|timeout)|(?:timeout|unavailable).*(?:registry|audit)|\bHTTP(?:\/\d(?:\.\d)?)?\s*(?:408|410|429|5\d\d)\b|status code\s*(?:408|410|429|5\d\d)/i;

function parseAuditJson(output) {
  const start = output.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(output.slice(start));
  } catch {
    return null;
  }
}

function highOrCritical(advisories = {}) {
  return Object.values(advisories).filter(advisory =>
    ["high", "critical"].includes(String(advisory?.severity).toLowerCase())
  );
}

export function classifyAuditResult({
  exitCode,
  stdout = "",
  stderr = "",
  error,
}) {
  if (error) return { status: "AUDIT_ERROR", findings: [] };

  const report = parseAuditJson(stdout);
  if (report) {
    const findings = highOrCritical(
      report.advisories ?? report.vulnerabilities
    );
    const counts = report.metadata?.vulnerabilities;
    const countFindings =
      Number(counts?.high ?? 0) + Number(counts?.critical ?? 0);
    if (findings.length > 0 || countFindings > 0) {
      return { status: "AUDIT_FINDINGS", findings };
    }
    if (exitCode === 0) return { status: "AUDIT_CLEAN", findings: [] };
  }

  if (exitCode === 0) return { status: "AUDIT_CLEAN", findings: [] };
  if (INFRASTRUCTURE_ERROR.test(`${stdout}\n${stderr}`)) {
    return { status: "AUDIT_INFRA_ERROR", findings: [] };
  }
  return { status: "AUDIT_ERROR", findings: [] };
}
