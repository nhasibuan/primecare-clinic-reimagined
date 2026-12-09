import express, { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { createServer as createViteServer } from "vite";
import viteConfig from "../../vite.config";
import { classifyRoute, statusForRoute } from "./routePolicy";

export async function setupVite(app: Express, server: Server) {
  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "../..",
        "client",
        "index.html"
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(app: Express) {
  const distPath =
    process.env.NODE_ENV === "development"
      ? path.resolve(import.meta.dirname, "../..", "dist", "public")
      : path.resolve(import.meta.dirname, "public");
  if (!fs.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  app.use(express.static(distPath));

  // Return 404 for missing static assets instead of falling through to SPA
  app.use("/assets/*", (_req, res) => {
    res.status(404).json({ error: "Asset not found" });
  });

  // Fall through to index.html for client-side routes — but with an honest
  // status: 200 for the routes the app actually declares, 404 for anything
  // else, so monitors and crawlers stop reading a soft-404 as "healthy".
  // The policy (and its test) live in `routePolicy.ts`.
  app.use("*", (req, res, next) => {
    const kind = classifyRoute(req.method, req.originalUrl);
    if (kind === "api") {
      // An API path that reached the SPA fallback is a missing endpoint, not a
      // page: JSON callers must never receive HTML.
      res.status(404).json({ error: "Not found" });
      return;
    }
    res
      .status(statusForRoute(kind))
      .set({ "X-Robots-Tag": kind === "spa" ? "noindex" : "noindex, nofollow" })
      .sendFile(path.resolve(distPath, "index.html"), err => {
        if (err) next(err);
      });
  });
}
