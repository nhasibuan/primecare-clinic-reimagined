import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  auth0ConfigFromEnv,
  buildAuthorizeUrl,
  decodeStateCookie,
  encodeStateCookie,
  exchangeCode,
  fetchIdentity,
  isAllowedIdentity,
  openIdForSubject,
  pkcePair,
  safeRedirectTarget,
  type Auth0Config,
} from "./auth0";

const config: Auth0Config = {
  domain: "dev-kinrda1eg5t0oyqt.jp.auth0.com",
  clientId: "client-123",
  clientSecret: "secret-456",
  redirectUri: "https://www.berkatinsani.id/api/auth0/callback",
  allowedEmails: ["norman@berkatinsani.id"],
  allowedDomain: "",
};

const env = {
  AUTH0_DOMAIN: "https://dev-kinrda1eg5t0oyqt.jp.auth0.com/",
  AUTH0_CLIENT_ID: "client-123",
  AUTH0_CLIENT_SECRET: "secret-456",
  AUTH0_CALLBACK_URL: "https://www.berkatinsani.id/api/auth0/callback",
  AUTH0_ALLOWED_EMAILS: " Norman@Berkatinsani.id , kedua@berkatinsani.id ",
} as NodeJS.ProcessEnv;

describe("auth0ConfigFromEnv", () => {
  it("normalises the domain and lowercases the allowlist", () => {
    const parsed = auth0ConfigFromEnv(env);
    expect(parsed?.domain).toBe("dev-kinrda1eg5t0oyqt.jp.auth0.com");
    expect(parsed?.allowedEmails).toEqual([
      "norman@berkatinsani.id",
      "kedua@berkatinsani.id",
    ]);
  });

  it("is off unless the tenant identifiers are present", () => {
    for (const missing of ["AUTH0_DOMAIN", "AUTH0_CLIENT_ID", "AUTH0_CALLBACK_URL"]) {
      const partial = { ...env, [missing]: "" };
      expect(auth0ConfigFromEnv(partial)).toBeNull();
    }
  });

  it("works without a client secret, for a public PKCE client", () => {
    const publicClient = { ...env, AUTH0_CLIENT_SECRET: "" };
    expect(auth0ConfigFromEnv(publicClient)?.clientSecret).toBe("");
  });
});

describe("pkcePair", () => {
  it("derives an S256 challenge from the verifier", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(
      createHash("sha256").update(verifier).digest("base64url")
    );
  });

  it("never repeats", () => {
    expect(pkcePair().verifier).not.toBe(pkcePair().verifier);
  });
});

describe("buildAuthorizeUrl", () => {
  it("carries the code-flow parameters the tenant needs", () => {
    const url = new URL(
      buildAuthorizeUrl(config, { state: "state-abc", codeChallenge: "chal" })
    );
    expect(url.origin).toBe("https://dev-kinrda1eg5t0oyqt.jp.auth0.com");
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("redirect_uri")).toBe(config.redirectUri);
    expect(url.searchParams.get("scope")).toBe("openid profile email");
    expect(url.searchParams.get("state")).toBe("state-abc");
    expect(url.searchParams.get("code_challenge")).toBe("chal");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });
});

describe("isAllowedIdentity", () => {
  it("accepts a listed, verified address", () => {
    expect(
      isAllowedIdentity(config, {
        email: "Norman@Berkatinsani.id",
        emailVerified: true,
      })
    ).toBe(true);
  });

  it("works where the allowlist is empty", () => {
    expect(
      isAllowedIdentity({ allowedEmails: [], allowedDomain: "" }, {
        email: "anyone@example.com",
        emailVerified: true,
      })
    ).toBe(false);
  });

  it("accepts a domain rule", () => {
    expect(
      isAllowedIdentity(
        { allowedEmails: [], allowedDomain: "berkatinsani.id" },
        { email: "staf@berkatinsani.id", emailVerified: true }
      )
    ).toBe(true);
    expect(
      isAllowedIdentity(
        { allowedEmails: [], allowedDomain: "berkatinsani.id" },
        { email: "staf@evil-berkatinsani.id", emailVerified: true }
      )
    ).toBe(false);
  });

  it("refuses an unverified address even when listed", () => {
    expect(
      isAllowedIdentity(config, {
        email: "norman@berkatinsani.id",
        emailVerified: false,
      })
    ).toBe(false);
  });
});

describe("state cookie", () => {
  it("round-trips a redirect target that contains a colon", () => {
    const value = encodeStateCookie({
      next: "/admin?tab=1:2",
      state: "s".repeat(22),
      verifier: "v".repeat(43),
    });
    expect(decodeStateCookie(value)).toEqual({
      next: "/admin?tab=1:2",
      state: "s".repeat(22),
      verifier: "v".repeat(43),
    });
  });

  it("rejects junk instead of guessing", () => {
    expect(decodeStateCookie(undefined)).toBeNull();
    expect(decodeStateCookie("not-base64-json")).toBeNull();
    expect(
      decodeStateCookie(Buffer.from('{"n":"/admin","s":"short","v":"x"}').toString("base64url"))
    ).toBeNull();
  });
});

describe("openIdForSubject", () => {
  it("keeps a normal subject readable", () => {
    expect(openIdForSubject("auth0|64f0a1b2c3d4")).toBe("auth0:auth0|64f0a1b2c3d4");
  });

  it("hashes a subject that cannot fit the 64-character column", () => {
    const long = `google-oauth2|${"9".repeat(80)}`;
    const openId = openIdForSubject(long);
    expect(openId.length).toBeLessThanOrEqual(64);
    expect(openId).toMatch(/^auth0:[0-9a-f]{48}$/);
    // Stable across calls, so the same person keeps one row.
    expect(openIdForSubject(long)).toBe(openId);
  });
});

describe("safeRedirectTarget", () => {
  it("keeps relative paths and blocks the rest", () => {
    expect(safeRedirectTarget("/admin?x=1")).toBe("/admin?x=1");
    expect(safeRedirectTarget("//evil.example")).toBe("/admin");
    expect(safeRedirectTarget("https://evil.example")).toBe("/admin");
    expect(safeRedirectTarget("/\\evil.example")).toBe("/admin");
    expect(safeRedirectTarget(undefined)).toBe("/admin");
  });
});

describe("token exchange", () => {
  const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/oauth/token")) {
      const body = String(init?.body ?? "");
      expect(body).toContain("grant_type=authorization_code");
      expect(body).toContain("code_verifier=verifier-123");
      return new Response(JSON.stringify({ access_token: "at-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/userinfo")) {
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer at-1");
      return new Response(
        JSON.stringify({
          sub: "auth0|abc",
          email: "norman@berkatinsani.id",
          email_verified: true,
          name: "Norman",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    throw new Error(`unexpected url ${url}`);
  }) as unknown as typeof fetch;

  it("exchanges the code and reads the identity", async () => {
    const { accessToken } = await exchangeCode(
      config,
      { code: "code-1", codeVerifier: "verifier-123" },
      okFetch
    );
    expect(accessToken).toBe("at-1");

    const identity = await fetchIdentity(config, accessToken, okFetch);
    expect(identity).toEqual({
      sub: "auth0|abc",
      email: "norman@berkatinsani.id",
      emailVerified: true,
      name: "Norman",
    });
  });

  it("surfaces a tenant error instead of pretending to succeed", async () => {
    const failing = (async () =>
      new Response(
        JSON.stringify({ error: "invalid_grant", error_description: "bad code" }),
        { status: 400, headers: { "content-type": "application/json" } }
      )) as unknown as typeof fetch;

    await expect(
      exchangeCode(config, { code: "x", codeVerifier: "y" }, failing)
    ).rejects.toThrow(/invalid_grant/);
  });
});
