/**
 * Stamp the build identity at process start.
 *
 * `/livez` reports `build`, which a release gate compares with the commit it
 * just deployed. Vercel hands us `VERCEL_GIT_COMMIT_SHA` for free; the VM does
 * not, and the systemd environment file is static. Reading HEAD from the
 * checkout the service runs from keeps the value honest across deploys without
 * threading a variable through every restart.
 *
 * Two readers, in order: the git binary (handles worktrees and packed refs),
 * then `.git/HEAD` directly. The second one exists because the service runs as
 * an unprivileged user in a root-owned checkout, where git refuses with
 * "detected dubious ownership" — and asking a web process to trust a directory
 * is a worse trade than reading one world-readable file.
 *
 * Never throws: a missing binary, a detached export or a shallow clone all
 * degrade to `unknown`, which is the truthful answer there.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildId } from "./health";

const SHA = /^[0-9a-f]{40}$/;

/**
 * The stamp written next to the built artefacts (`dist/build-sha`).
 *
 * This is the only source that cannot drift: it travels with the bundle, so
 * `/livez` reports the commit the running code was built from even if the
 * checkout has moved on or `.git` is absent (a host provisioned by rsync).
 * Found the hard way: a host that pulled a newer commit without rebuilding kept
 * reporting the old build while the files changed underneath it.
 */
export function buildShaFromDist(cwd: string = process.cwd()): string | null {
  try {
    const sha = readFileSync(join(cwd, "dist", "build-sha"), "utf8").trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

export function gitHead(cwd: string = process.cwd(), timeoutMs = 1500): string | null {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Read the commit straight out of `.git/HEAD` (handles the `ref:` indirection). */
export function headFromDotGit(cwd: string = process.cwd()): string | null {
  try {
    const gitDir = join(cwd, ".git");
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (SHA.test(head)) return head;
    const ref = /^ref:\s*(\S+)$/.exec(head);
    if (!ref) return null;
    const sha = readFileSync(join(gitDir, ref[1]), "utf8").trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Fills GIT_SHA when the environment did not provide one. Idempotent. */
export function stampBuildSha(env: NodeJS.ProcessEnv = process.env): string {
  if (buildId(env) === "unknown") {
    const sha = buildShaFromDist() ?? gitHead() ?? headFromDotGit();
    if (sha) env.GIT_SHA = sha;
  }
  return buildId(env);
}
