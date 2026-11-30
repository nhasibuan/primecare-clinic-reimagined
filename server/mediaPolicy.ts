/**
 * Media visibility policy.
 *
 * Media is split into two classes:
 *   - PUBLIC  — brand/service/clinician/facility imagery shown on the public site.
 *   - PRIVATE — documents (scans, letters, forms) that may contain patient data.
 *
 * Private objects must live in a separate, private bucket: a public-read bucket
 * cannot be un-published once a URL is known, and the browser caches it for a
 * year (`storageProxy.ts`). The policy is therefore fail-closed: a private
 * category is rejected unless `S3_BUCKET_PRIVATE` is configured.
 *
 * Pure functions only — safe to import from routers, storage and tests without
 * pulling in the database, S3 SDK, or Express.
 */

export type MediaVisibility = "public" | "private";

/** Categories that are never served from the public-read bucket. */
export const PRIVATE_MEDIA_CATEGORIES: ReadonlySet<string> = new Set([
  "document",
]);

export function isPrivateMediaCategory(category: string): boolean {
  return PRIVATE_MEDIA_CATEGORIES.has(category);
}

export function mediaVisibilityFor(category: string): MediaVisibility {
  return isPrivateMediaCategory(category) ? "private" : "public";
}

export class MediaPolicyError extends Error {
  readonly code = "MEDIA_PRIVATE_BUCKET_REQUIRED" as const;

  constructor(message: string) {
    super(message);
    this.name = "MediaPolicyError";
  }
}

/**
 * Asserts that an upload of `category` is allowed with the storage
 * configuration currently available.
 *
 * @param privateBucketConfigured whether `S3_BUCKET_PRIVATE` is set.
 * @throws {MediaPolicyError} when a private-category upload has no private bucket.
 */
export function assertMediaUploadAllowed(
  category: string,
  privateBucketConfigured: boolean
): MediaVisibility {
  const visibility = mediaVisibilityFor(category);
  if (visibility === "private" && !privateBucketConfigured) {
    throw new MediaPolicyError(
      "Unggahan dokumen dinonaktifkan: bucket privat (S3_BUCKET_PRIVATE) belum dikonfigurasi. " +
        "Simpan dokumen pasien di luar aplikasi sampai bucket privat tersedia."
    );
  }
  return visibility;
}
