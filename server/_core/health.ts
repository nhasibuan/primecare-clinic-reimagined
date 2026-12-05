/**
 * Health signals, shared by both runtimes.
 *
 * Two endpoints, two jobs — mixing them is what makes failover slow:
 *
 *   GET /livez   → process is up. No database, no Redis, no model calls.
 *                  This is what a failover router and an "is the site alive"
 *                  monitor may call: it must answer in milliseconds even when
 *                  Neon is cold, otherwise the router waits for the database
 *                  and then fails over to a backup that waits for the same one.
 *   GET /healthz → deep check. Pings the database, returns 503 when it is down.
 *                  For monitors only; never on the failover decision path.
 *
 * Both carry `runtime` ("vps" | "vercel") and `build`, so a monitor can tell
 * "we are on the backup" from "we are on the primary" and a release gate can
 * compare the commit actually serving traffic with the one it just deployed.
 */

/** Which deployment is answering. Vercel sets VERCEL=1 in its functions. */
export function runtimeName(env: NodeJS.ProcessEnv = process.env): "vps" | "vercel" {
  return env.VERCEL ? "vercel" : "vps";
}

/** Commit actually serving traffic; "unknown" when the build did not record it. */
export function buildId(env: NodeJS.ProcessEnv = process.env): string {
  const sha = env.GIT_SHA?.trim() || env.VERCEL_GIT_COMMIT_SHA?.trim();
  return sha && sha.length > 0 ? sha : "unknown";
}

export type LivezBody = {
  ok: true;
  runtime: "vps" | "vercel";
  build: string;
  timestamp: string;
};

/** Liveness payload. Pure: no I/O, so it can never be the reason a check hangs. */
export function livezBody(
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date()
): LivezBody {
  return {
    ok: true,
    runtime: runtimeName(env),
    build: buildId(env),
    timestamp: now.toISOString(),
  };
}
