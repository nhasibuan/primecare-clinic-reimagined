// Neon Object Storage (S3-compatible) helpers.
//
// Uploads go straight to the branch bucket with the AWS SDK; reads are served
// through /manus-storage/{key} (see _core/storageProxy.ts) so the client keeps
// a single, stable URL shape. Public-read buckets redirect to the object's
// stable URL; private buckets redirect to a short-lived presigned GET.
//
// Two buckets are supported on purpose (see server/mediaPolicy.ts):
//   S3_BUCKET          public_read  — brand/service/clinician imagery
//   S3_BUCKET_PRIVATE  private      — documents that may contain patient data
// A private-category upload is refused when S3_BUCKET_PRIVATE is unset, so a
// misconfiguration cannot silently publish a patient document.

import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { MediaVisibility } from "./mediaPolicy";

type StorageConfig = {
  bucket: string;
  /** Private companion bucket; absent means document uploads are disabled. */
  privateBucket?: string;
  endpoint: string;
  region: string;
  /** Set for a public_read bucket, e.g. https://<endpoint>/<bucket>. */
  publicBaseUrl?: string;
};

function getStorageConfig(): StorageConfig {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const bucket = process.env.S3_BUCKET;
  const region = process.env.AWS_REGION;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

  if (!endpoint || !bucket || !region || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Storage config missing: set AWS_ENDPOINT_URL_S3, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and S3_BUCKET (run `neon deploy` to pull them)."
    );
  }

  return {
    bucket,
    privateBucket: process.env.S3_BUCKET_PRIVATE?.trim() || undefined,
    endpoint: endpoint.replace(/\/+$/, ""),
    region,
    publicBaseUrl: process.env.S3_PUBLIC_BASE_URL?.replace(/\/+$/, ""),
  };
}

/** True when a private bucket is configured (documents may be uploaded). */
export function isPrivateBucketConfigured(): boolean {
  return Boolean(process.env.S3_BUCKET_PRIVATE?.trim());
}

/** Bucket name for a visibility class; throws when the private one is missing. */
function bucketFor(config: StorageConfig, visibility: MediaVisibility): string {
  if (visibility === "private") {
    if (!config.privateBucket) {
      throw new Error(
        "Private media requested but S3_BUCKET_PRIVATE is not configured."
      );
    }
    return config.privateBucket;
  }
  return config.bucket;
}

const _clients = new Map<string, S3Client>();

function getS3Client(config: StorageConfig): S3Client {
  const cached = _clients.get(config.bucket);
  if (cached) return cached;
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    },
    // Neon Object Storage uses path-style addressing, not virtual-hosted.
    forcePathStyle: true,
  });
  _clients.set(config.bucket, client);
  return client;
}

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

/** Uploads an object and returns its stable in-app URL. */
export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
  visibility: MediaVisibility = "public"
): Promise<{ key: string; url: string }> {
  const config = getStorageConfig();
  const client = getS3Client(config);
  const key = appendHashSuffix(normalizeKey(relKey));
  const body =
    typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);

  await client.send(
    new PutObjectCommand({
      Bucket: bucketFor(config, visibility),
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentLength: body.byteLength,
      // Keys carry a random suffix, so the bytes behind a key never change.
      // Private objects still get a long cache lifetime: the proxy route is
      // authenticated, and the presigned URL itself expires after an hour.
      CacheControl: "public, max-age=31536000, immutable",
    })
  );

  return { key, url: `/manus-storage/${key}` };
}

/** Public URL shape used by the app; the proxy resolves it to real bytes. */
export async function storageGet(
  relKey: string
): Promise<{ key: string; url: string }> {
  const key = normalizeKey(relKey);
  return { key, url: `/manus-storage/${key}` };
}

export type StorageReadTarget = {
  url: string;
  /** True when the URL is stable and safe for long-lived browser caching. */
  cacheable: boolean;
};

/**
 * Resolves a storage key to the URL the proxy should redirect to.
 * A public_read bucket gets its stable object URL; a private bucket gets a
 * presigned GET that expires shortly.
 */
export async function storageGetReadTarget(
  relKey: string,
  visibility: MediaVisibility = "public"
): Promise<StorageReadTarget> {
  const config = getStorageConfig();
  const key = normalizeKey(relKey);

  if (visibility === "public" && config.publicBaseUrl) {
    return {
      url: `${config.publicBaseUrl}/${encodeURIComponent(key).replace(/%2F/g, "/")}`,
      cacheable: true,
    };
  }

  const client = getS3Client(config);
  const url = await getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucketFor(config, visibility),
      Key: key,
    }),
    { expiresIn: 3600 }
  );
  return { url, cacheable: false };
}

/** Presigned GET URL for sharing a private object without exposing credentials. */
export async function storageGetSignedUrl(relKey: string): Promise<string> {
  const config = getStorageConfig();
  const client = getS3Client(config);
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucketFor(config, "private"),
      Key: normalizeKey(relKey),
    }),
    { expiresIn: 3600 }
  );
}
