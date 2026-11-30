import "dotenv/config";
import { validateProductionEnv } from "./env";
import express from "express";
import crypto from "crypto";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerDevAuthRoutes } from "./devAuth";
import { registerStorageProxy } from "./storageProxy";
import { handleLocalLogin } from "../localAuth";
import { recordAuditLog } from "../auditLog";
import { getClientIp } from "../appointmentRequest";
import { COOKIE_NAME, PROD_COOKIE_NAME } from "@shared/const";
import { getSessionCookieName, getSessionCookieOptions } from "./cookies";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { resolveListenPort } from "./listenPort";
import { serveStatic, setupVite } from "./vite";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function startServer() {
  validateProductionEnv();
  const app = express();
  const server = createServer(app);
  // Only the loopback ingress (the Cloudflare tunnel on 127.0.0.1) is trusted
  // to set X-Forwarded-For. Trusting a hop count ("1") let a client that
  // reached the origin port directly forge its own IP and escape the per-IP
  // rate limits and pollute the audit trail.
  app.set("trust proxy", "loopback");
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
  // Health check — returns 503 when the database is unreachable.
  app.get("/healthz", async (_req, res) => {
    const { getDb } = await import("../db");
    const db = await getDb();
    if (db) {
      // Optionally ping the DB to verify the connection is alive
      try {
        await db.execute("SELECT 1");
        res.json({
          status: "ok",
          db: "connected",
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        res.status(503).json({
          status: "degraded",
          db: "connected_but_failing",
          error: error instanceof Error ? error.message : "Unknown error",
          timestamp: new Date().toISOString(),
        });
      }
    } else {
      res.status(503).json({
        status: "degraded",
        db: "unavailable",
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
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // Production never drifts to another port: the reverse proxy, the systemd
  // unit and the deploy health check all target the configured one, so
  // binding elsewhere would report a healthy deploy that serves nothing.
  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await resolveListenPort({
    preferredPort,
    isProduction: process.env.NODE_ENV === "production",
    probe: isPortAvailable,
  });

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // In production bind loopback only: the Cloudflare tunnel reaches the app
  // over 127.0.0.1, so listening on all interfaces would expose the origin
  // directly (bypassing Cloudflare) as a public attack surface — which is how
  // the origin port was reachable on the host's public IP. Development keeps
  // the default binding so local/LAN preview still works.
  const listenHost =
    process.env.NODE_ENV === "production" ? "127.0.0.1" : undefined;

  server.listen(port, listenHost, () => {
    console.log(
      `Server running on http://${listenHost ?? "localhost"}:${port}/`
    );
  });
}

// Startup failures (bad environment, port collision, unhandled boot error) must
// exit non-zero: a zero exit looks like a clean shutdown to systemd's restart
// policy and to the post-boot self-check, hiding a service that never served.
startServer().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "error",
      component: "startup",
      message: "Server failed to start; exiting non-zero.",
      error: error instanceof Error ? error.message : String(error),
    })
  );
  process.exit(1);
});
