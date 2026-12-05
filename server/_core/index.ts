import "dotenv/config";
import { validateProductionEnv } from "./env";
import { createServer } from "http";
import net from "net";
import { createApp } from "./app";
import { stampBuildSha } from "./buildStamp";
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

/**
 * Node runtime entry (the VM / systemd deployment). The Express app itself is
 * built by `createApp()` so the same application can also be exported as a
 * serverless handler in `api/index.ts`.
 */
async function startServer() {
  validateProductionEnv();
  stampBuildSha();

  const app = createApp();
  const server = createServer(app);

  // Development serves the client through Vite's middleware (HMR needs the
  // http server); production serves the built SPA from dist/public. This is
  // registered here, not in createApp(), so the serverless entry never pulls
  // Vite or the static middleware into the function bundle.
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
