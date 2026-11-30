import type { Express } from "express";
import { HttpError } from "../../shared/_core/errors";
import { getMediaAssetByStorageKey } from "../repositories/clinicRepository";
import { mediaVisibilityFor } from "../mediaPolicy";
import { storageGetReadTarget } from "../storage";
import { sdk } from "./sdk";

/**
 * Serves uploaded objects at /manus-storage/{key}.
 *
 * The route is an allowlist, not an open presigner: the key must exist in
 * `media_assets`. Anything else is a 404, so an arbitrary key from the bucket
 * cannot be turned into a signed URL.
 *
 * Visibility comes from the asset category (`server/mediaPolicy.ts`):
 *   - public  → 307 to the stable object URL (cache 1 year)
 *   - private → admin session required, then a short-lived presigned GET
 *
 * `publicUrl` never contains credentials; the S3 keys stay server-side.
 */
export function registerStorageProxy(app: Express) {
  app.get("/manus-storage/*", async (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    if (!key) {
      res.status(400).send("Missing storage key");
      return;
    }

    try {
      const asset = await getMediaAssetByStorageKey(key);
      if (!asset) {
        // Unknown key: do not sign it. Keeps the route from acting as a
        // generic "presign anything in the bucket" oracle.
        res.status(404).send("Not found");
        return;
      }

      const visibility = mediaVisibilityFor(asset.category);
      if (visibility === "private") {
        const user = await sdk.authenticateRequest(req);
        if (user.role !== "admin") {
          res.status(403).send("Forbidden");
          return;
        }
        // Private bytes are per-session: no shared/browser cache.
        res.set("Cache-Control", "private, no-store");
        res.set("X-Content-Type-Options", "nosniff");
      } else {
        res.set("Cache-Control", "public, max-age=31536000, immutable");
      }

      const target = await storageGetReadTarget(key, visibility);
      res.redirect(307, target.url);
    } catch (err) {
      if (err instanceof HttpError) {
        // authenticateRequest throws ForbiddenError for a missing/invalid session.
        res.status(err.statusCode).send(err.message);
        return;
      }
      console.error("[StorageProxy] failed:", err);
      res.status(502).send("Storage proxy error");
    }
  });
}
