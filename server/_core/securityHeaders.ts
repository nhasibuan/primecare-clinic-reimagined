/**
 * Security-header policy, as a pure value instead of middleware.
 *
 * Extracted from `app.ts` because the policy is a decision, not behaviour: it
 * can now be asserted in a unit test instead of only observed by starting a
 * server and reading headers off the wire.
 *
 * Two rules that the previous inline version got wrong:
 *
 * 1. **Allowed image origins are derived, not remembered.** Media is served by
 *    an S3-compatible store whose public base URL is deployment-specific
 *    (`S3_PUBLIC_BASE_URL`). The old policy named `https://*.manus.space`, the
 *    scaffold's storage host, which stopped existing when storage moved to
 *    Neon; a CSP that names yesterday's host fails *silently* — the browser
 *    simply does not render the image, and nothing logs. Now the store's own
 *    origin is computed from the environment and the scaffold host is gone.
 * 2. **Frame protection is asserted twice.** `X-Frame-Options: DENY` covers
 *    old browsers; `frame-ancestors 'none'` is the CSP equivalent that modern
 *    ones actually honour.
 *
 * Development keeps `unsafe-inline`/`unsafe-eval` for Vite's HMR client;
 * production does not.
 */

/** Image hosts the editorial content itself references (clinic photos, logo). */
const EDITORIAL_IMAGE_HOSTS = [
  "https://i.imgur.com",
  "https://*.imgur.com",
  "https://*.iili.io",
] as const;

/** `https://host` for an absolute http(s) URL, else null. Never throws. */
export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/**
 * Image origins the browser is allowed to fetch: the object store's own origin
 * (derived from `S3_PUBLIC_BASE_URL` so a redirect from `/manus-storage/*`
 * still loads) followed by the editorial hosts the content hard-codes.
 */
export function mediaImageOrigins(
  publicBaseUrl: string | null | undefined = process.env.S3_PUBLIC_BASE_URL
): string[] {
  const store = originOf(publicBaseUrl);
  return store ? [store, ...EDITORIAL_IMAGE_HOSTS] : [...EDITORIAL_IMAGE_HOSTS];
}

export type HeaderContext = {
  /** Production drops the dev-only script allowances. */
  production: boolean;
  /** Overrides `mediaImageOrigins()` in tests. */
  mediaOrigins?: string[];
};

export function contentSecurityPolicy({
  production,
  mediaOrigins = mediaImageOrigins(),
}: HeaderContext): string {
  const scriptSrc = production
    ? "script-src 'self' https://challenges.cloudflare.com"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com";

  return [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${mediaOrigins.join(" ")}`,
    "font-src 'self'",
    // Turnstile is the only third-party the app talks to from the browser.
    "connect-src 'self' https://challenges.cloudflare.com",
    "frame-src https://www.youtube.com https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    scriptSrc,
  ].join("; ");
}

/** The complete header set applied to every response. */
export function securityHeaders(ctx: HeaderContext): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": contentSecurityPolicy(ctx),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    // Deprecated; kept at 0 so no browser tries the legacy filter instead of CSP.
    "X-XSS-Protection": "0",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
  if (ctx.production) {
    headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains";
  }
  return headers;
}
