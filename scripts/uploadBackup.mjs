#!/usr/bin/env node
/**
 * Upload one encrypted backup archive to the object store, then read it back.
 *
 * Why this exists: a dump that lives only on the machine it backs up is not a
 * backup, it is a second copy of the failure. The database is managed (Neon),
 * the host is not — losing the VM loses every archive with it, and Neon's
 * free-tier history retention is measured in hours.
 *
 * The write is verified, not assumed: after `PutObject` the script calls
 * `HeadObject` and compares length and the sha256 it stored as object metadata.
 * A silent partial upload is the failure mode worth catching, so a mismatch
 * exits non-zero and the systemd unit reports failure (which emails).
 *
 * Usage:
 *   node scripts/uploadBackup.mjs /root/backups/pg/primecare-<stamp>.dump.gpg
 *
 * Environment (already present in /root/secrets/primecare.env):
 *   AWS_ENDPOINT_URL_S3, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
 *   S3_BUCKET_PRIVATE (falls back to S3_BUCKET), BACKUP_S3_PREFIX (optional).
 */

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const file = process.argv[2];
if (!file) {
  console.error("usage: uploadBackup.mjs <archive.dump.gpg>");
  process.exit(2);
}

const bucket = process.env.S3_BUCKET_PRIVATE || process.env.S3_BUCKET;
const endpoint = process.env.AWS_ENDPOINT_URL_S3;
const region = process.env.AWS_REGION || "us-east-1";
const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
const prefix = (process.env.BACKUP_S3_PREFIX || "backups/pg").replace(/\/+$/, "");

const missing = Object.entries({ bucket, endpoint, accessKeyId, secretAccessKey })
  .filter(([, value]) => !value)
  .map(([name]) => name);
if (missing.length > 0) {
  console.error(`offsite upload not configured: missing ${missing.join(", ")}`);
  process.exit(2);
}

const body = readFileSync(file);
const sha256 = createHash("sha256").update(body).digest("hex");
const key = `${prefix}/${basename(file)}`;
const bytes = statSync(file).size;

const client = new S3Client({
  region,
  endpoint,
  forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
});

/** One line, no stack trace: this runs inside a systemd job and an email. */
function describe(error) {
  const status = error?.$metadata?.httpStatusCode;
  const name = error?.name ?? "Error";
  const code = error?.Code ?? error?.code;
  return [status, name, code].filter(Boolean).join(" ");
}

try {
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: "application/octet-stream",
      Metadata: { sha256, "source-host": process.env.HOSTNAME || "unknown" },
    })
  );

  const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  const remoteBytes = Number(head.ContentLength ?? -1);
  const remoteSha = head.Metadata?.sha256;

  if (remoteBytes !== bytes || remoteSha !== sha256) {
    console.error(
      `offsite verification FAILED ${bucket}/${key}: local ${bytes}B sha=${sha256}, ` +
        `remote ${remoteBytes}B sha=${remoteSha}`
    );
    process.exit(1);
  }

  console.log(`offsite ok s3://${bucket}/${key} bytes=${bytes} sha256=${sha256}`);
} catch (error) {
  // Most likely cause in practice: the storage credential was rotated in the
  // console and this env file still holds the old one (all requests 403 while
  // the key id itself still matches).
  console.error(
    `offsite upload failed for s3://${bucket}/${key}: ${describe(error)}` +
      (error?.$metadata?.httpStatusCode === 403
        ? " — the storage credential is not authorized; issue a new one and update /root/secrets/primecare.env"
        : "")
  );
  process.exit(1);
}
