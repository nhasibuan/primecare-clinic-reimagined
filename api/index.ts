/**
 * Vercel serverless entry.
 *
 * Vercel serves the built SPA from `dist/public` itself, so this handler only
 * covers `/api/*` and `/healthz` (see `vercel.json` rewrites). It reuses the
 * same Express application as the VM deployment — no second implementation to
 * drift.
 */
import { createApp } from "../server/_core/app";

const app = createApp({ serveClient: false });

export default app;
