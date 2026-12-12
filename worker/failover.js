/**
 * Failover router for the clinic site.
 *
 * Sits on the zone (route: berkatinsani.id/*) and forwards to the VM. If the
 * VM is unreachable — process down, tunnel down, host gone — reads are served
 * by the Vercel mirror and writes go there too, because the mirror shares the
 * same Neon database and the same idempotency keys (see the app's README).
 *
 * Deliberate choices, each one a bug we would otherwise ship:
 *
 * - The health decision is made from the response to the real request, not
 *   from a separate probe: a probe can succeed while the page fails, and it
 *   doubles the load on a box that is already struggling.
 * - A 4xx from the VM is a normal answer (bad schedule, CAPTCHA, rate limit)
 *   and is returned untouched. Only 5xx, a network error or the timeout means
 *   "the VM cannot serve this", because failing a 400 over would turn a
 *   validation message into a second, confusing failure.
 * - POST is failed over as well: the clinic's one public mutation is
 *   idempotent, so a retry cannot create a second appointment. Without that
 *   guarantee the correct behaviour would be to refuse the write instead.
 * - The timeout (12 s) is longer than the app's slowest legitimate path, so a
 *   slow answer is not mistaken for a dead server. Requests that hang longer
 *   than that are, by definition, not serving the visitor.
 * - Failure of the backup itself is reported as 502 rather than masked: a
 *   blank page teaches nobody anything.
 */

// Origins, in the order they should be tried: the primary host (its own
// tunnel), then the Vercel mirror.
//
// Why not one tunnel with two connectors? Measured on 2026-12-08: with the same
// tunnel token on both hosts, Cloudflare balances between the connectors and
// "stops sending traffic" to a connector only when the *tunnel* fails — not when
// the application behind it does. Stopping the app on one host produced 502s
// from that connector until the Worker fell through to Vercel, i.e. the healthy
// second host was never used. Dedicated tunnels plus an explicit order is what
// actually gives primary → mirror.
//
// The second VPS host (vm-17-99-ubuntu, `origin.berkatinsani.id`) was
// decommissioned on 2026-12-12. It was never a working standby: DEPLOY_HOST
// pointed at it, so it received every deploy to main by accident rather than by
// policy, and it had drifted behind the primary. Removed rather than kept.
const DEFAULT_ORIGINS = [
  "https://primary.berkatinsani.id", // vm-33-253-rockylinux (primary)
];
const BACKUP = "https://primecare-clinic-reimagined.vercel.app";
const PRIMARY_TIMEOUT_MS = 12_000;

/**
 * Paths that must never be replaying on the mirror.
 *
 * An auth flow is stateful: the state cookie and the pending authorization
 * live in one deployment. Failing the callback over to the other one produced
 * "Auth0 sign-in is not configured" — technically correct (the mirror has no
 * tenant) and completely useless to the person trying to log in. These paths
 * get the primary's answer, or the primary's failure. Nothing else.
 */
const NO_FAILOVER_PREFIXES = ["/api/auth0/", "/api/auth/"];

export default {
  async fetch(request, env) {
    // Overridable so the backup branch can be exercised without taking the
    // real site down (set ORIGINS to a dead host in a drill).
    const origins = (env?.ORIGINS ? env.ORIGINS.split(",") : DEFAULT_ORIGINS)
      .map(value => value.trim())
      .filter(Boolean);
    const incoming = new URL(request.url);
    const pinToPrimary = NO_FAILOVER_PREFIXES.some(prefix =>
      incoming.pathname.startsWith(prefix)
    );
    // A stateful flow may be answered by either *host* (both have the tenant and
    // their own state store) but never by the mirror, which has no tenant.

    // A request body can be read once. The clone must be taken *before* the
    // primary attempt, or a POST that has to fail over arrives at the mirror
    // with an empty body — which is how a submission would silently turn into
    // a validation error instead of being recorded.
    const retrySource = request.clone();

    let fallbackReason = "";

    for (let index = 0; index < origins.length; index += 1) {
      const origin = origins[index];
      const originUrl = new URL(incoming.pathname + incoming.search, origin);
      try {
        const response = await fetch(
          new Request(originUrl.toString(), request),
          { signal: AbortSignal.timeout(PRIMARY_TIMEOUT_MS), redirect: "manual" }
        );
        if (response.status < 500) {
          const out = new Response(response.body, response);
          out.headers.set("x-served-by", index === 0 ? "primary" : `standby-${index}`);
          return out;
        }
        fallbackReason = `origin${index + 1}_${response.status}`;
      } catch (error) {
        fallbackReason =
          (error?.name === "TimeoutError" ? "timeout" : "unreachable") + `_origin${index + 1}`;
      }
    }

    // Auth paths stop here: the mirror cannot finish a login it did not start.
    if (pinToPrimary) {
      return new Response(
        "Layanan autentikasi sedang tidak dapat diakses. Coba lagi sebentar lagi.",
        {
          status: 503,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            "x-served-by": "none",
            "x-failover-reason": fallbackReason,
          },
        }
      );
    }

    const backupUrl = new URL(incoming.pathname + incoming.search, BACKUP);
    try {
      const backupResponse = await fetch(
        new Request(backupUrl.toString(), retrySource),
        { signal: AbortSignal.timeout(PRIMARY_TIMEOUT_MS) }
      );
      const out = new Response(backupResponse.body, backupResponse);
      out.headers.set("x-served-by", "vercel");
      out.headers.set("x-failover-reason", fallbackReason);
      return out;
    } catch {
      return new Response(
        "Layanan sedang tidak dapat diakses. Silakan hubungi klinik melalui WhatsApp: https://wa.me/6285215862526",
        {
          status: 502,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            "x-served-by": "none",
            "x-failover-reason": fallbackReason,
          },
        }
      );
    }
  },
};
