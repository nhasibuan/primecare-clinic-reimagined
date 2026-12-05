/**
 * Express application factory, shared by every runtime:
 *
 *   - `server/_core/index.ts` (VM): builds the app, adds Vite in development or
 *     the built SPA in production, and listens on the resolved port.
 *   - `api/index.ts` (Vercel): exports the same app as the serverless handler;
 *     Vercel serves `dist/public` itself, so no static middleware here.
 *
 * Keeping one factory is what makes the two deployments the same application:
 * security headers, body limits, auth routes, the storage proxy, /healthz and
 * the tRPC router are registered once and cannot drift apart.
 */

import "dotenv/config";
import express, { type Express } from "express";
import crypto from "crypto";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerAuth0Routes } from "../auth0";
import { registerDevAuthRoutes } from "./devAuth";
import { registerStorageProxy } from "./storageProxy";
import { handleLocalLogin } from "../localAuth";
import { recordAuditLog } from "../auditLog";
import { getClientIp } from "../appointmentRequest";
import { COOKIE_NAME, PROD_COOKIE_NAME } from "@shared/const";
import { getSessionCookieName, getSessionCookieOptions } from "./cookies";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { buildId, livezBody, runtimeName } from "./health";

export function createApp(): Express {
  const app = express();
  // Only the loopback ingress (the Cloudflare tunnel on 127.0.0.1) is trusted
  // to set X-Forwarded-For. Trusting a hop count ("1") let a client that
  // reached the origin port directly forge its own IP and escape the per-IP
  // rate limits and pollute the audit trail. A platform that fronts the app
  // itself (Vercel) sets TRUST_PROXY to its hop count instead.
  const trustProxy = process.env.TRUST_PROXY?.trim();
  app.set(
    "trust proxy",
    trustProxy ? (/^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy) : "loopback"
  );

  // ── Request ID for tracing ──
  app.use((req, _res, next) => {
    req.headers["x-request-id"] =
      req.headers["x-request-id"] || crypto.randomUUID();
    next();
  });

  // The media-upload tRPC mutation sends base64-encoded files (up to 5 MB raw →
  // ~7 MB base64), so it needs a larger limit on its specific path.
  // Mounted BEFORE the global 1 MB parser so Express applies this limit first.
  app.use("/api/trpc/clinic.uploadMedia", express.json({ limit: "7mb" }));
  // Default body limit — kept small to reduce request-body DoS surface.
  // Must come AFTER route-specific overrides (Express uses the first matching parser).
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));

  // ── Security headers (defence-in-depth, complements reverse-proxy) ──
  const cspBase = [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.manus.space https://i.imgur.com https://*.imgur.com https://*.iili.io",
    "font-src 'self'",
    "connect-src 'self' https://*.manus.space https://challenges.cloudflare.com",
    "frame-src https://www.youtube.com https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  // Vite HMR injects inline scripts; production keeps strict self-only policy.
  const cspDev = [
    ...cspBase,
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com",
  ].join("; ");
  const cspProd = [
    ...cspBase,
    "script-src 'self' https://challenges.cloudflare.com",
  ].join("; ");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-XSS-Protection", "0"); // modern browsers use CSP instead
    res.setHeader(
      "Content-Security-Policy",
      process.env.NODE_ENV === "production" ? cspProd : cspDev
    );
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()"
    );
    if (process.env.NODE_ENV === "production") {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains"
      );
    }
    next();
  });

  registerStorageProxy(app);
  registerOAuthRoutes(app);
  registerAuth0Routes(app);
  registerDevAuthRoutes(app);

  // Self-hosted admin login (production path when OAuth is not configured).
  app.post("/api/auth/login", handleLocalLogin);
  app.post("/api/auth/logout", (req, res) => {
    const cookieOptions = getSessionCookieOptions(req);
    const current = getSessionCookieName();
    // Clear both names: a stale cookie under the other name would otherwise
    // survive logout and shadow the next login attempt.
    res.clearCookie(current, { ...cookieOptions, maxAge: -1 });
    res.clearCookie(
      current === PROD_COOKIE_NAME ? COOKIE_NAME : PROD_COOKIE_NAME,
      {
        path: "/",
      }
    );
    void recordAuditLog({
      actorId: null,
      action: "auth.logout",
      entityType: "session",
      detail: "local admin logout",
      ipAddress: getClientIp(req),
    });
    res.json({ success: true });
  });

  // Liveness: no database, no Redis. Safe for a failover router to call — it
  // must not turn a cold Neon into "the primary is down".
  app.get("/livez", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(livezBody());
  });

  // Health check — returns 503 when the database is unreachable.
  app.get("/healthz", async (_req, res) => {
    const { getDb } = await import("../db");
    const db = await getDb();
    const runtime = runtimeName();
    const build = buildId();
    if (db) {
      // Optionally ping the DB to verify the connection is alive
      try {
        await db.execute("SELECT 1");
        res.json({
          status: "ok",
          db: "connected",
          runtime,
          build,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        res.status(503).json({
          status: "degraded",
          db: "connected_but_failing",
          runtime,
          build,
          error: error instanceof Error ? error.message : "Unknown error",
          timestamp: new Date().toISOString(),
        });
      }
    } else {
      res.status(503).json({
        status: "degraded",
        db: "unavailable",
        runtime,
        build,
        timestamp: new Date().toISOString(),
      });
    }
  });

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );

  return app;
}
