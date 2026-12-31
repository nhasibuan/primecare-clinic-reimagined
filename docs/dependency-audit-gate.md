# Dependency Audit Gate — Operations Guide

## What this gate checks

The dependency gate uses two independent vulnerability signals:

1. **Production audit:** pinned pnpm 11 runs `pnpm audit --prod --audit-level=high`.
   High and critical findings fail the gate. A recognized registry/API error is
   reported as `AUDIT_INFRA_ERROR` with a GitHub warning instead of being
   misreported as a vulnerability.
2. **OSV-Scanner:** a SHA-pinned reusable workflow scans the dependency lockfile
   recursively. Pull requests fail when they introduce a new vulnerability
   compared with the base branch. Weekly and main-branch scans upload full
   results to GitHub code scanning without failing on pre-existing findings.

The native audit is also part of the production deploy verification. The
classifier distinguishes findings, recognized infrastructure failures, and
unknown command errors. Unknown errors fail closed.

## What happened in the linked CI run

The failed audit job on 2026-12-31 did **not** show an HTTP 410 or a retired
registry endpoint. It reported three high-severity production advisories:

| Package      | Advisory            | Affected locked version | Fixed version |
| ------------ | ------------------- | ----------------------: | ------------: |
| `mysql2`     | GHSA-f763-mv98-7rv9 |                  3.24.2 |        3.25.0 |
| `parse5`     | GHSA-wp8c-jm64-5g84 |                   7.3.0 |         8.1.1 |
| `es-toolkit` | GHSA-mc5p-3gj7-h877 |                  1.52.0 |        1.53.1 |

The lockfile is updated to patched transitive releases. Where the transitive
parent still selected an affected major, exact, documented pnpm overrides were
added in `pnpm-workspace.yaml`. The pnpm 11 migration also moves
`patchedDependencies` and `overrides` there, and replaces the old
`onlyBuiltDependencies` allowlist with pnpm 11's `allowBuilds` map.

The supplied endpoint-retirement diagnosis was therefore not confirmed by the
run log. If a future run does encounter endpoint retirement or a registry
outage, the classifier should emit `AUDIT_INFRA_ERROR` and the OSV workflow
remains an independent signal.

## Reading the result

| Status              | Meaning                                                                               | Action                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUDIT_CLEAN`       | No high or critical production advisories were returned.                              | Continue the normal review and deployment checks.                                                                                           |
| `AUDIT_FINDINGS`    | A high or critical production advisory was returned.                                  | Update the affected dependency or make a documented, reviewed exception.                                                                    |
| `AUDIT_INFRA_ERROR` | The audit API/registry was unavailable or returned a recognized infrastructure error. | Treat the native audit as degraded, not clean. Review the GitHub warning and confirm the independent OSV result before relying on the gate. |
| `AUDIT_ERROR`       | The command failed for an unrecognized reason or returned an unusable response.       | Inspect the job log; this result fails closed.                                                                                              |

The `AUDIT_INFRA_ERROR` status is visible as a workflow warning and output. It
does not create an issue or send a Slack notification automatically. If the
degradation persists beyond one business day, open an issue labeled
`security/audit-infra` and notify the platform/security owner.

## Remediating a finding

1. Read the advisory and its affected paths; do not equate advisory severity
   with application reachability.
2. Prefer updating the dependency or its transitive parent, then regenerate
   and review `pnpm-lock.yaml`.
3. `pnpm audit --fix=update --prod` can propose lockfile updates. Review the
   complete diff: pnpm may also revise manifest ranges or other lock metadata.
   Do not accept unrelated dependency churn without review.
4. If the upstream parent still resolves a vulnerable transitive version, use
   an exact version in `pnpm-workspace.yaml`, add a comment with the GHSA and
   rationale, then run typecheck, tests, build, and the audit.
5. Do not silence a finding solely to make CI green. Any accepted exception
   must cite the GHSA, scope, rationale, and expiry/review condition; verify
   the ignore mechanism supported by the pinned pnpm version first.

There was no CVE-based ignore list in this repository at the time this guide
was written. pnpm 11 audit findings identify GitHub Security Advisories
(GHSAs); do not assume pnpm 10-era CVE configuration will be honored.

## Coverage and limits

- `pnpm audit --prod` checks the resolved production dependency graph at query
  time. It excludes development dependencies by design.
- OSV-Scanner compares lockfile-derived results on pull requests and performs
  weekly/full scans. It covers the resolved packages represented by the
  lockfile, including transitive dependencies.
- A lockfile scan does not guarantee discovery of packages bundled inside
  another package when those bundled sources are not represented as separate
  lockfile entries. This workflow does not currently generate or scan a
  CycloneDX SBOM.
- Neither scanner computes whether vulnerable code is reachable at runtime,
  detects vulnerabilities without an advisory, or proves a green result is
  safe. They do not replace code review, secret scanning, container scanning,
  or runtime hardening.

Treat a clean result as one supply-chain signal, not proof of safety.

## Toolchain and workflow controls

- `package.json` pins pnpm 11.29.2 with package integrity; both workflows assert
  the exact version before auditing or installing.
- Audit and deploy workflows use SHA-pinned third-party Actions. Review pins
  deliberately when upgrading them.
- CI installs from the committed lockfile with `pnpm install --frozen-lockfile`.
- The dependency workflow runs on dependency-related pull requests, pushes to
  `main`, and weekly. The OSV PR check compares the feature branch with its
  target branch; scheduled/full results are visible under GitHub code scanning.
- `pnpm-workspace.yaml` is the authoritative location for pnpm overrides,
  patched dependencies, and the `allowBuilds` install-script allowlist.
