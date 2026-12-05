/**
 * Auth0 (OIDC) sign-in for clinic staff.
 *
 * The self-hosted username/password path stays: it is the recovery route when
 * Auth0 is unreachable, and the only route on a deployment without a tenant.
 * Auth0 is additive — it signs in with the organisation's identity provider and
 * then issues the *same* session cookie, so every protected tRPC procedure and
 * the audit log keep working untouched.
 *
 * Security decisions worth naming:
 *
 * - **Authorization code + PKCE**, with `state` bound to a host-only,
 *   HttpOnly, `__Host-` cookie. A forged `state` cannot work because the
 *   attacker cannot plant that cookie in the victim's browser.
 * - **Identity comes from `/userinfo` over TLS**, using the access token the
 *   token endpoint just issued — the browser is never the source of truth for
 *   who the user is.
 * - **Fail closed on the allowlist.** An empty `AUTH0_ALLOWED_EMAILS` and no
 *   `AUTH0_ALLOWED_DOMAIN` means "nobody signs in through Auth0", not
 *   "everybody does". A tenant is not an access-control list: anyone can be
 *   invited to it, and this account can read patient records.
 * - **No password is ever handled here**, so there is nothing to leak or log.
 */

import { createHash, randomBytes } from "node:crypto";
import { parse as parseCookieHeader } from "cookie";
import type { Express, Request, Response } from "express";

import { SESSION_TTL_MS } from "@shared/const";
import { getSessionCookieName, getSessionCookieOptions } from "./_core/cookies";
import { sdk } from "./_core/sdk";
import { recordAuditLog } from "./auditLog";
import { getClientIp } from "./appointmentRequest";
import { upsertUser } from "./repositories/userRepository";
import { isAdminEmail } from "./repositories/userRepository";

/** Host-only, so it cannot be set by a sibling subdomain. */
export const AUTH0_STATE_COOKIE = "__Host-auth0_state";
/**
 * How long a started login stays valid. Auth0's own login can take a few
 * minutes (password managers, 2FA, a slow phone), and an expired cookie
 * surfaces as the same "state mismatch" as a forged one — so the window is
 * generous while still short enough to be useless to an attacker.
 */
export const AUTH0_STATE_TTL_MS = 30 * 60_000;

export type Auth0Config = {
  domain: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowedEmails: string[];
  allowedDomain: string;
};

/**
 * Reads the tenant configuration, or null when the feature is off.
 *
 * Domain, client id and callback are required; the client secret is optional,
 * because a tenant may be configured as a public client (PKCE, auth method
 * "none"). A half-configured tenant is a redirect loop, not a feature, so it is
 * treated as "not configured" rather than failing at the callback unhelpfully.
 */
export function auth0ConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): Auth0Config | null {
  const domain = (env.AUTH0_DOMAIN ?? "").trim();
  const clientId = (env.AUTH0_CLIENT_ID ?? "").trim();
  const clientSecret = (env.AUTH0_CLIENT_SECRET ?? "").trim();
  const redirectUri = (env.AUTH0_CALLBACK_URL ?? "").trim();
  if (!domain || !clientId || !redirectUri) return null;

  return {
    // Accept both `tenant.auth0.com` and `https://tenant.auth0.com/`.
    domain: domain.replace(/^https?:\/\//, "").replace(/\/+$/, ""),
    clientId,
    clientSecret,
    redirectUri,
    allowedEmails: (env.AUTH0_ALLOWED_EMAILS ?? "")
      .split(",")
      .map(value => value.trim().toLowerCase())
      .filter(Boolean),
    allowedDomain: (env.AUTH0_ALLOWED_DOMAIN ?? "").trim().toLowerCase().replace(/^@/, ""),
  };
}

/** RFC 7636 verifier/challenge pair (S256). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Authorization URL for the code flow. */
export function buildAuthorizeUrl(
  config: Auth0Config,
  params: { state: string; codeChallenge: string }
): string {
  const url = new URL(`https://${config.domain}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", "openid profile email");
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/**
 * Whether an identity may sign in.
 *
 * Emails are compared case-insensitively; a domain rule (`@clinic.example`)
 * exists for the common case of "anyone with a staff mailbox". Unverified
 * addresses never pass — an unverified email is a claim, not an identity.
 */
export function isAllowedIdentity(
  config: Pick<Auth0Config, "allowedEmails" | "allowedDomain">,
  identity: { email?: string | null; emailVerified?: boolean }
): boolean {
  const email = (identity.email ?? "").trim().toLowerCase();
  if (!email || identity.emailVerified !== true) return false;
  if (config.allowedEmails.includes(email)) return true;
  if (config.allowedDomain) {
    return email.endsWith(`@${config.allowedDomain}`);
  }
  return false;
}

/** The state cookie carries the redirect target, the state and the PKCE verifier. */
export type Auth0State = { next: string; state: string; verifier: string };

/**
 * Base64url JSON rather than `a:b:c`: a redirect target can contain a colon,
 * and guessing at delimiters is how a "safe" redirect quietly becomes an open
 * one. Decoding is strict — anything unexpected is treated as absent.
 */
export function encodeStateCookie(value: Auth0State): string {
  return Buffer.from(
    JSON.stringify({ n: value.next, s: value.state, v: value.verifier }),
    "utf8"
  ).toString("base64url");
}

export function decodeStateCookie(cookieValue: string | undefined): Auth0State | null {
  if (!cookieValue) return null;
  try {
    const raw = JSON.parse(
      Buffer.from(cookieValue, "base64url").toString("utf8")
    ) as { n?: unknown; s?: unknown; v?: unknown };
    if (
      typeof raw.n !== "string" ||
      typeof raw.s !== "string" ||
      typeof raw.v !== "string" ||
      raw.s.length < 16 ||
      raw.v.length < 32
    ) {
      return null;
    }
    return { next: raw.n, state: raw.s, verifier: raw.v };
  } catch {
    return null;
  }
}

type TokenResponse = {
  access_token?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
};

export type Auth0Identity = {
  sub: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
};

/** Exchanges the authorization code. Throws on a tenant error. */
export async function exchangeCode(
  config: Auth0Config,
  params: { code: string; codeVerifier: string },
  fetchImpl: typeof fetch = fetch
): Promise<{ accessToken: string; identity?: Auth0Identity }> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    code: params.code,
    redirect_uri: config.redirectUri,
    code_verifier: params.codeVerifier,
  });
  // A public client (token endpoint auth method "none") has no secret; sending
  // an empty one is a client-authentication failure, not a fallback.
  if (config.clientSecret) body.set("client_secret", config.clientSecret);

  const response = await fetchImpl(`https://${config.domain}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      `Auth0 token exchange failed: ${payload.error ?? response.status} ${payload.error_description ?? ""}`.trim()
    );
  }
  return { accessToken: payload.access_token };
}

/** Reads the identity behind an access token. */
export async function fetchIdentity(
  config: Auth0Config,
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<Auth0Identity> {
  const response = await fetchImpl(`https://${config.domain}/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`Auth0 userinfo failed: ${response.status}`);
  }
  const payload = (await response.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  if (!payload.sub) throw new Error("Auth0 userinfo returned no subject");

  return {
    sub: payload.sub,
    email: payload.email,
    emailVerified: payload.email_verified === true,
    name: payload.name,
  };
}

/** Only same-origin relative paths — mirrors the OAuth flow's guard. */
export function safeRedirectTarget(raw: string | undefined | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/admin";
  }
  return raw;
}

/**
 * Stable local identity for an Auth0 subject.
 *
 * `users.openId` is 64 characters wide and an Auth0 `sub` can be longer than
 * that (a social connection subject carries the provider id in full). Anything
 * over the column width is replaced by a hash of the subject: still stable, so
 * the same person keeps one row, and it can never fail an insert at the moment
 * someone is trying to log in.
 */
export function openIdForSubject(sub: string): string {
  const direct = `auth0:${sub}`;
  if (direct.length <= 64) return direct;
  return `auth0:${createHash("sha256").update(sub).digest("hex").slice(0, 48)}`;
}

const cookieOptions = (req: Request) => ({
  ...getSessionCookieOptions(req),
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
});

export function registerAuth0Routes(app: Express): void {
  app.get("/api/auth0/status", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ enabled: auth0ConfigFromEnv() !== null });
  });

  app.get("/api/auth0/start", (req: Request, res: Response) => {
    const config = auth0ConfigFromEnv();
    if (!config) {
      res.status(503).json({ error: "Auth0 sign-in is not configured." });
      return;
    }

    const next = safeRedirectTarget(
      typeof req.query.next === "string" ? req.query.next : undefined
    );
    const state = randomBytes(16).toString("base64url");
    const { verifier, challenge } = pkcePair();

    res.cookie(
      AUTH0_STATE_COOKIE,
      encodeStateCookie({ next, state, verifier }),
      { ...cookieOptions(req), maxAge: AUTH0_STATE_TTL_MS }
    );

    res.redirect(buildAuthorizeUrl(config, { state, codeChallenge: challenge }));
  });

  app.get("/api/auth0/callback", async (req: Request, res: Response) => {
    const config = auth0ConfigFromEnv();
    if (!config) {
      res.status(503).send("Auth0 sign-in is not configured.");
      return;
    }

    const code = typeof req.query.code === "string" ? req.query.code : undefined;
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    const issuer = typeof req.query.iss === "string" ? req.query.iss : undefined;

    // Auth0 appends `iss` to the callback. If it is present and names a
    // different tenant, this response was not meant for us.
    if (issuer && !issuer.replace(/\/+$/, "").endsWith(config.domain)) {
      res.status(403).json({ error: "unexpected issuer" });
      return;
    }
    const cookie = parseCookieHeader(req.headers.cookie ?? "")[AUTH0_STATE_COOKIE];
    const parsed = decodeStateCookie(cookie);
    const next = safeRedirectTarget(parsed?.next);

    res.clearCookie(AUTH0_STATE_COOKIE, { path: "/", secure: true, sameSite: "lax" });

    if (!code || !state || !parsed || parsed.state !== state) {
      await recordAuditLog({
        actorId: null,
        action: "auth.login",
        entityType: "session",
        detail: "auth0 callback rejected (state mismatch)",
        ipAddress: getClientIp(req),
      });
      // A stale or foreign callback is a dead end, but the visitor should be
      // told what to do instead of being handed JSON they will reload.
      res
        .status(403)
        .type("html")
        .send(
          `<!doctype html><meta charset="utf-8"><title>Login kedaluwarsa</title>` +
            `<body style="font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.25rem;color:#173047;line-height:1.6">` +
            `<h1 style="font-size:1.25rem">Sesi login tidak cocok atau sudah kedaluwarsa</h1>` +
            `<p>Sesi login hanya berlaku 10 menit dan hanya di browser tempat login dimulai. ` +
            `Silakan mulai lagi dari halaman login.</p>` +
            `<p><a href="/login" style="color:#039CB7;font-weight:600">Kembali ke halaman login</a></p>` +
            `</body>`
        );
      return;
    }

    try {
      const { accessToken } = await exchangeCode(config, {
        code,
        codeVerifier: parsed.verifier,
      });
      const identity = await fetchIdentity(config, accessToken);

      // Env allowlist first (cheap, no I/O); then an existing admin row, so a
      // colleague can be added by editing their user record rather than by
      // redeploying. A database error here must not open the door, so a failed
      // lookup counts as "not an admin".
      let allowed = isAllowedIdentity(config, identity);
      if (!allowed && identity.email) {
        try {
          allowed = await isAdminEmail(identity.email);
        } catch {
          allowed = false;
        }
      }

      if (!allowed) {
        const who = identity.email ?? identity.name ?? identity.sub;
        await recordAuditLog({
          actorId: null,
          action: "auth.login",
          entityType: "session",
          detail: `auth0 login refused for ${who} (not on the allowlist)`,
          ipAddress: getClientIp(req),
        });
        res
          .status(403)
          .type("text/plain; charset=utf-8")
          .send(
            `Akun ${who} tidak diizinkan masuk ke panel klinik.`
          );
        return;
      }

      const openId = openIdForSubject(identity.sub);
      await upsertUser({
        openId,
        name: identity.name ?? identity.email ?? "Staff",
        email: identity.email,
        loginMethod: "auth0",
        lastSignedIn: new Date(),
        role: "admin",
      });

      const sessionToken = await sdk.createSessionToken(openId, {
        name: identity.name ?? identity.email ?? "Staff",
        expiresInMs: SESSION_TTL_MS,
      });

      res.cookie(getSessionCookieName(), sessionToken, {
        ...cookieOptions(req),
        maxAge: SESSION_TTL_MS,
      });
      res.clearCookie(getSessionCookieName() === "app_session_id" ? "__Host-app_session_id" : "app_session_id", {
        path: "/",
        secure: true,
        sameSite: "lax",
      });

      await recordAuditLog({
        actorId: null,
        action: "auth.login",
        entityType: "session",
        detail: `auth0 sign-in (${identity.email ?? identity.sub})`,
        ipAddress: getClientIp(req),
      });

      res.redirect(next);
    } catch (error) {
      await recordAuditLog({
        actorId: null,
        action: "auth.login",
        entityType: "session",
        detail: `auth0 sign-in failed: ${error instanceof Error ? error.message : "unknown"}`.slice(0, 300),
        ipAddress: getClientIp(req),
      });
      // 400, not 502: the gateway did its job, the login did not. Cloudflare
      // also replaces origin 5xx with its own page, which would hide this.
      res
        .status(400)
        .type("html")
        .send(
          `<!doctype html><meta charset="utf-8"><title>Login gagal</title>` +
            `<body style="font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.25rem;color:#173047;line-height:1.6">` +
            `<h1 style="font-size:1.25rem">Login melalui Auth0 gagal</h1>` +
            `<p>Kode login tidak berlaku lagi atau permintaan tidak lengkap. Silakan coba lagi.</p>` +
            `<p><a href="/login" style="color:#039CB7;font-weight:600">Kembali ke halaman login</a></p>` +
            `</body>`
        );
    }
  });
}
