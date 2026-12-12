/**
 * Which response a request path deserves — as data, not as `app.use("*")`.
 *
 * The SPA used to answer **200 for every unknown path**. That is invisible to
 * users (the router renders `NotFound`) but it poisons everything that reads
 * status codes: uptime monitors on `/cart`, `/wp-admin`, `/register` stayed
 * green forever, crawlers indexed a soft-404, and a broken link could not be
 * distinguished from a working one.
 *
 * The table below is the contract. Real routes get 200, assets keep 404ing,
 * and anything else is served the SPA shell **with a 404 status** so the human
 * still sees a page while machines see the truth.
 *
 * Add a route here when you add it to `client/src/App.tsx` — the test next to
 * this file fails if the two drift.
 */

/** Client-side routes from `client/src/App.tsx` (`<Route path=…>`). */
export const SPA_ROUTES = [
  "/",
  "/osd",
  "/login",
  "/admin",
  "/admin/users",
  "/admin/captcha",
  "/admin/osd",
  "/404",
] as const;

/**
 * Paths owned by the server or the bundler. They are registered before the SPA
 * fallback, so this classification only decides what happens when they miss —
 * an API path must never fall through to HTML, or a failing JSON caller gets a
 * page of markup it cannot parse.
 */
const SERVER_PREFIXES = ["/api/", "/manus-storage/"] as const;
const SERVER_EXACT = ["/api", "/livez", "/healthz"] as const;

/** Files a browser or crawler asks for by name; a miss is a 404, not a page. */
const STATIC_FILES = [
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
] as const;

export type RouteKind = "api" | "asset" | "spa" | "unknown";

/** Lower-case, query-less, slash-collapsed, no trailing slash (except root). */
export function normalizePath(rawPath: string): string {
  const withoutQuery = rawPath.split("?")[0]?.split("#")[0] ?? "/";
  const collapsed = withoutQuery.replace(/\/{2,}/g, "/");
  const withLeadingSlash = collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
  if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")) {
    return withLeadingSlash.replace(/\/+$/, "");
  }
  return withLeadingSlash;
}

export function classifyRoute(method: string, rawPath: string): RouteKind {
  const path = normalizePath(rawPath);

  if (SERVER_EXACT.includes(path as (typeof SERVER_EXACT)[number])) return "api";
  if (SERVER_PREFIXES.some(prefix => path.startsWith(prefix))) return "api";
  if (path.startsWith("/assets/")) return "asset";
  if (STATIC_FILES.includes(path as (typeof STATIC_FILES)[number])) return "asset";
  if (SPA_ROUTES.includes(path as (typeof SPA_ROUTES)[number])) return "spa";

  // A POST to an unknown path is a client mistake, never a route: say 404.
  void method;
  return "unknown";
}

/** HTTP status for the SPA fallback response. */
export function statusForRoute(kind: RouteKind): number {
  return kind === "spa" ? 200 : 404;
}
