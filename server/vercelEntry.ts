/**
 * Serverless entry source. `scripts/buildVercelEntry.mjs` bundles this file into
 * `api/index.js` (see that script for why the entry is not itself in `api/`).
 *
 * Vercel serves the built SPA from `dist/public`, so this handler only covers
 * `/api/*`, `/healthz` and `/manus-storage/*` (see `vercel.json`). It reuses the
 * same Express application as the VM deployment — no second implementation to
 * drift — and deliberately does not import Vite or the static middleware, which
 * belong to the Node entry.
 */
import { createApp } from "./_core/app";

export default createApp();
