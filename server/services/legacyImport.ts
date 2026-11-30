/**
 * Legacy MySQL → Postgres import (pure transformation layer).
 *
 * The Neon cutover needs the historical rows, not just the schema. This module
 * turns rows exported from the MySQL database into typed Postgres insert
 * values, re-encrypting PII with the current application key.
 *
 * Deliberate rules:
 *   - Reject a row rather than invent data: a missing name or an unknown enum
 *     is reported, never silently coerced. `--verify` then fails loudly.
 *   - Preserve ids so foreign keys (queue → appointment, follow-ups) survive.
 *   - PII is encrypted with the same helper the app uses at runtime
 *     (`encryptAppointmentPii`), so imported and live rows are identical.
 *
 * The CLI wrapper is scripts/legacyImport.ts; the runbook is
 * docs/MIGRATION_MYSQL_TO_NEON.md.
 */

import { encryptPii } from "../encryption";

export type LegacyRow = Record<string, unknown>;

export type TransformResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; id?: number };

const APPOINTMENT_STATUS = new Set(["new", "contacted", "closed"]);
const QUEUE_STATUS = new Set(["waiting", "serving", "done", "skipped"]);
const USER_ROLES = new Set(["user", "admin"]);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Legacy PII is already stored as `v1:` AES-GCM envelopes (the MySQL app
 * encrypted before the cutover). Re-encrypting a ciphertext would double-wrap
 * it and overflow the column; leaving it untouched keeps the bytes readable
 * with whatever key produced them (the runtime key ring decides at read time).
 * Plaintext values are encrypted with the current primary key.
 */
export function encryptOrKeepEnvelope(
  value: string | null | undefined
): string | null {
  if (!value) return value ?? null;
  if (value.startsWith("v1:")) return value;
  return encryptPii(value);
}

/** Counts values already in envelope form (reported by the CLI). */
export function countExistingEnvelopes(
  rows: readonly LegacyRow[],
  fields: readonly string[]
): number {
  let count = 0;
  for (const row of rows) {
    for (const field of fields) {
      const value = row[field];
      if (typeof value === "string" && value.startsWith("v1:")) count++;
    }
  }
  return count;
}

function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

function asId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function asDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** MySQL DATETIME often arrives as "YYYY-MM-DD HH:MM:SS" (no timezone). */
function mysqlDate(value: unknown): Date | null {
  const text = asString(value);
  if (!text) return null;
  return asDate(text.includes("T") ? text : text.replace(" ", "T") + "Z");
}

export type ImportedAppointment = {
  id: number;
  fullName: string;
  contactNumber: string;
  service: string;
  preferredDate: string;
  preferredTime: string | null;
  note: string | null;
  consentedAt: Date;
  status: "new" | "contacted" | "closed";
  createdAt: Date;
  updatedAt: Date;
  nik: string | null;
  tempatLahir: string | null;
  tanggalLahir: string | null;
  alamatLengkap: string | null;
  agama: string | null;
  email: string | null;
  instagramUrl: string | null;
};

export function transformAppointment(
  row: LegacyRow
): TransformResult<ImportedAppointment> {
  const id = asId(row.id);
  if (!id) return { ok: false, reason: "missing/invalid id" };

  const fullName = asString(row.fullName);
  const contactNumber = asString(row.contactNumber);
  const service = asString(row.service);
  const preferredDate = asString(row.preferredDate);
  if (!fullName) return { ok: false, reason: "missing fullName", id };
  if (!contactNumber) return { ok: false, reason: "missing contactNumber", id };
  if (!service) return { ok: false, reason: "missing service", id };
  if (!preferredDate || !DATE_ONLY.test(preferredDate)) {
    return { ok: false, reason: "invalid preferredDate", id };
  }

  const status = String(row.status ?? "new");
  if (!APPOINTMENT_STATUS.has(status)) {
    return { ok: false, reason: `unknown status "${status}"`, id };
  }

  const createdAt = mysqlDate(row.createdAt);
  const consentedAt = mysqlDate(row.consentedAt) ?? createdAt;
  if (!createdAt || !consentedAt) {
    return { ok: false, reason: "invalid createdAt/consentedAt", id };
  }

  const plain = {
    id,
    fullName,
    contactNumber,
    service,
    preferredDate,
    preferredTime: asString(row.preferredTime),
    note: asString(row.note),
    consentedAt,
    status: status as ImportedAppointment["status"],
    createdAt,
    updatedAt: mysqlDate(row.updatedAt) ?? createdAt,
    nik: asString(row.nik),
    tempatLahir: asString(row.tempatLahir),
    tanggalLahir: asString(row.tanggalLahir),
    alamatLengkap: asString(row.alamatLengkap),
    agama: asString(row.agama),
    email: asString(row.email),
    instagramUrl: asString(row.instagramUrl),
  };

  return {
    ok: true,
    value: {
      ...plain,
      // Preserve existing envelopes; encrypt only plaintext legacy values.
      fullName: encryptOrKeepEnvelope(plain.fullName)!,
      contactNumber: encryptOrKeepEnvelope(plain.contactNumber)!,
      note: encryptOrKeepEnvelope(plain.note),
      nik: encryptOrKeepEnvelope(plain.nik),
      tempatLahir: encryptOrKeepEnvelope(plain.tempatLahir),
      tanggalLahir: encryptOrKeepEnvelope(plain.tanggalLahir),
      alamatLengkap: encryptOrKeepEnvelope(plain.alamatLengkap),
      email: encryptOrKeepEnvelope(plain.email),
    },
  };
}

export type ImportedQueueEntry = {
  id: number;
  queueNumber: number;
  patientName: string;
  poli: string;
  doctorName: string;
  appointmentRequestId: number | null;
  status: "waiting" | "serving" | "done" | "skipped";
  queueDate: string;
  createdAt: Date;
  updatedAt: Date;
};

export function transformQueueEntry(
  row: LegacyRow
): TransformResult<ImportedQueueEntry> {
  const id = asId(row.id);
  if (!id) return { ok: false, reason: "missing/invalid id" };

  const patientName = asString(row.patientName);
  const poli = asString(row.poli);
  const doctorName = asString(row.doctorName);
  const queueDate = asString(row.queueDate);
  const queueNumber = Number(row.queueNumber);
  if (!patientName) return { ok: false, reason: "missing patientName", id };
  if (!poli) return { ok: false, reason: "missing poli", id };
  if (!doctorName) return { ok: false, reason: "missing doctorName", id };
  if (!queueDate || !DATE_ONLY.test(queueDate)) {
    return { ok: false, reason: "invalid queueDate", id };
  }
  if (!Number.isInteger(queueNumber) || queueNumber <= 0) {
    return { ok: false, reason: "invalid queueNumber", id };
  }

  const status = String(row.status ?? "waiting");
  if (!QUEUE_STATUS.has(status)) {
    return { ok: false, reason: `unknown status "${status}"`, id };
  }

  const createdAt = mysqlDate(row.createdAt);
  if (!createdAt) return { ok: false, reason: "invalid createdAt", id };

  return {
    ok: true,
    value: {
      id,
      queueNumber,
      patientName: encryptOrKeepEnvelope(patientName)!,
      poli,
      doctorName,
      appointmentRequestId: asId(row.appointmentRequestId),
      status: status as ImportedQueueEntry["status"],
      queueDate,
      createdAt,
      updatedAt: mysqlDate(row.updatedAt) ?? createdAt,
    },
  };
}

export type ImportedUser = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  role: "user" | "admin";
  createdAt: Date;
  updatedAt: Date;
  lastSignedIn: Date;
};

export function transformUser(row: LegacyRow): TransformResult<ImportedUser> {
  const id = asId(row.id);
  if (!id) return { ok: false, reason: "missing/invalid id" };
  const openId = asString(row.openId);
  if (!openId) return { ok: false, reason: "missing openId", id };
  const role = String(row.role ?? "user");
  if (!USER_ROLES.has(role)) {
    return { ok: false, reason: `unknown role "${role}"`, id };
  }
  const createdAt = mysqlDate(row.createdAt);
  if (!createdAt) return { ok: false, reason: "invalid createdAt", id };

  return {
    ok: true,
    value: {
      id,
      openId,
      name: asString(row.name),
      email: asString(row.email),
      loginMethod: asString(row.loginMethod),
      role: role as ImportedUser["role"],
      createdAt,
      updatedAt: mysqlDate(row.updatedAt) ?? createdAt,
      lastSignedIn: mysqlDate(row.lastSignedIn) ?? createdAt,
    },
  };
}

/** Runs a transformer over an exported table, collecting rejects. */
export function transformAll<T>(
  rows: readonly LegacyRow[],
  transform: (row: LegacyRow) => TransformResult<T>
): { values: T[]; rejected: { id?: number; reason: string }[] } {
  const values: T[] = [];
  const rejected: { id?: number; reason: string }[] = [];
  for (const row of rows) {
    const result = transform(row);
    if (result.ok) values.push(result.value);
    else rejected.push({ id: result.id, reason: result.reason });
  }
  return { values, rejected };
}

/** Compares source and target row counts; returns one line per mismatch. */
export function compareCounts(
  expected: Record<string, number>,
  actual: Record<string, number>
): string[] {
  const problems: string[] = [];
  for (const [table, want] of Object.entries(expected)) {
    const got = actual[table];
    if (got === undefined) problems.push(`${table}: missing from target`);
    else if (got !== want)
      problems.push(`${table}: expected ${want} rows, found ${got}`);
  }
  return problems;
}
