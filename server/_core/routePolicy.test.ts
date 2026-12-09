/**
 * The 404 policy only helps if it stays in sync with the router, so the last
 * test in this file reads `client/src/App.tsx` and fails when a route is added
 * there but not here. That is the drift that made the old catch-all dangerous:
 * a status code that no longer means anything.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  SPA_ROUTES,
  classifyRoute,
  normalizePath,
  statusForRoute,
} from "./routePolicy";

describe("normalizePath", () => {
  it("strips query strings and fragments", () => {
    expect(normalizePath("/osd?x=1#y")).toBe("/osd");
    expect(normalizePath("/admin/users/")).toBe("/admin/users");
  });

  it("collapses duplicate slashes and keeps the root", () => {
    expect(normalizePath("//admin//users")).toBe("/admin/users");
    expect(normalizePath("/")).toBe("/");
  });

  it("adds a leading slash when the caller hands over a bare path", () => {
    expect(normalizePath("login")).toBe("/login");
  });
});

describe("classifyRoute", () => {
  it("treats server-owned prefixes as API", () => {
    expect(classifyRoute("GET", "/api/trpc/auth.me")).toBe("api");
    expect(classifyRoute("GET", "/api/auth/login")).toBe("api");
    expect(classifyRoute("GET", "/livez")).toBe("api");
    expect(classifyRoute("GET", "/healthz")).toBe("api");
    expect(classifyRoute("GET", "/manus-storage/a.png")).toBe("api");
  });

  it("treats bundler output and named static files as assets", () => {
    expect(classifyRoute("GET", "/assets/index-abc123.js")).toBe("asset");
    expect(classifyRoute("GET", "/favicon.ico")).toBe("asset");
    expect(classifyRoute("GET", "/robots.txt")).toBe("asset");
  });

  it("recognises the routes the app actually declares", () => {
    for (const route of SPA_ROUTES) {
      expect(classifyRoute("GET", route)).toBe("spa");
    }
    expect(classifyRoute("GET", "/admin/users/")).toBe("spa");
  });

  it("calls everything else unknown — this is what makes 404 honest", () => {
    for (const path of ["/cart", "/wp-admin", "/register", "/nonexistent", "/admin/secrets"]) {
      expect(classifyRoute("GET", path)).toBe("unknown");
    }
  });
});

describe("statusForRoute", () => {
  it("returns 200 only for declared client routes", () => {
    expect(statusForRoute("spa")).toBe(200);
    expect(statusForRoute("unknown")).toBe(404);
    expect(statusForRoute("asset")).toBe(404);
    expect(statusForRoute("api")).toBe(404);
  });
});

describe("SPA_ROUTES drift", () => {
  it("matches every <Route path=…> in client/src/App.tsx", () => {
    const appSource = readFileSync(
      join(process.cwd(), "client", "src", "App.tsx"),
      "utf8"
    );
    const declared = [
      ...appSource.matchAll(/<Route\s+path=\{?"([^"]+)"/g),
    ].map(match => match[1]);
    expect(declared.length).toBeGreaterThan(0);
    expect([...declared].sort()).toEqual([...SPA_ROUTES].sort());
  });
});
