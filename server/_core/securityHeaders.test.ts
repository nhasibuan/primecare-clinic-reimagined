/**
 * The header policy is the thing that silently fails when it is wrong: a CSP
 * that omits the object store's origin does not error, it just refuses to paint
 * the image. These tests pin the two failure modes that actually happened —
 * a scaffold host that no longer exists, and a redirect target that was never
 * listed.
 */

import { describe, expect, it } from "vitest";

import {
  contentSecurityPolicy,
  mediaImageOrigins,
  originOf,
  securityHeaders,
} from "./securityHeaders";

describe("originOf", () => {
  it("returns scheme://host for absolute URLs", () => {
    expect(originOf("https://bucket.example.com/a/b.png")).toBe(
      "https://bucket.example.com"
    );
    expect(originOf("  https://x.test:8443/p  ")).toBe("https://x.test:8443");
  });

  it("rejects relative, protocol-less and garbage input without throwing", () => {
    for (const bad of ["", null, undefined, "/manus-storage/a.png", "not a url", "javascript:alert(1)"]) {
      expect(originOf(bad as string | null | undefined)).toBeNull();
    }
  });
});

describe("mediaImageOrigins", () => {
  it("derives the object store origin from S3_PUBLIC_BASE_URL", () => {
    const origins = mediaImageOrigins(
      "https://br-ancient-tree-bivas97o.storage.c-5.ap-southeast-1.aws.neon.tech/a01"
    );
    expect(origins[0]).toBe(
      "https://br-ancient-tree-bivas97o.storage.c-5.ap-southeast-1.aws.neon.tech"
    );
    expect(origins).toContain("https://i.imgur.com");
  });

  it("falls back to the editorial hosts when no store is configured", () => {
    const origins = mediaImageOrigins("");
    expect(origins).toEqual(["https://i.imgur.com", "https://*.imgur.com", "https://*.iili.io"]);
  });
});

describe("contentSecurityPolicy", () => {
  const ctx = {
    production: true,
    mediaOrigins: ["https://store.example.com", "https://i.imgur.com"],
  };

  it("no longer allows the retired scaffold storage host", () => {
    expect(contentSecurityPolicy(ctx)).not.toMatch(/manus\.space/);
  });

  it("allows the derived store origin for images", () => {
    expect(contentSecurityPolicy(ctx)).toContain(
      "img-src 'self' data: blob: https://store.example.com https://i.imgur.com"
    );
  });

  it("drops unsafe-inline/unsafe-eval from script-src in production", () => {
    const prod = contentSecurityPolicy(ctx);
    expect(prod).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(prod).not.toContain("unsafe-eval");

    const dev = contentSecurityPolicy({ ...ctx, production: false });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("'unsafe-inline'");
  });

  it("asserts frame protection in CSP as well as the header", () => {
    const csp = contentSecurityPolicy(ctx);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(securityHeaders(ctx)["X-Frame-Options"]).toBe("DENY");
  });

  it("keeps object-src and base-uri locked down", () => {
    const csp = contentSecurityPolicy(ctx);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
  });
});

describe("securityHeaders", () => {
  it("sets HSTS only in production", () => {
    const prod = securityHeaders({ production: true, mediaOrigins: [] });
    const dev = securityHeaders({ production: false, mediaOrigins: [] });
    expect(prod["Strict-Transport-Security"]).toMatch(/max-age=63072000/);
    expect(dev["Strict-Transport-Security"]).toBeUndefined();
  });

  it("always sends nosniff and a referrer policy", () => {
    const headers = securityHeaders({ production: true, mediaOrigins: [] });
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["Permissions-Policy"]).toContain("camera=()");
  });
});
