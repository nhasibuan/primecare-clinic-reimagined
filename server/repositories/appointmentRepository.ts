import { createHash } from "node:crypto";

import { and, desc, eq, gte, lte, type SQL } from "drizzle-orm";
import {
  appointmentRequests,
  whatsappFollowUpActivities,
} from "../../drizzle/schema";
import { getDb, requireDb } from "../db";
import { encryptPiiFields, decryptPiiFields } from "../encryption";

export type AppointmentRequestInput = {
  fullName: string;
  contactNumber: string;
  service: string;
  preferredDate: string;
  preferredTime?: string | null;
  note?: string | null;
  idempotencyKey?: string | null;
};

export type WhatsAppFollowUpActivityInput = {
  appointmentRequestId: number;
  messageStatus: "draft_copied" | "whatsapp_opened";
  finalDraftLength: number;
  recordedBy: number;
};

export type WhatsAppFollowUpActivityFilters = {
  messageStatus?: "draft_copied" | "whatsapp_opened";
  startAt?: Date;
  endAt?: Date;
};

/** PII fields that are encrypted at rest (names, contact details, demographics, notes). */
const PII_FIELDS = [
  "fullName",
  "contactNumber",
  "note",
  "nik",
  "tempatLahir",
  "tanggalLahir",
  "alamatLengkap",
  "email",
] as const;
type PiiField = (typeof PII_FIELDS)[number];
type PiiRecord = Record<PiiField, string | null | undefined>;

/** Encrypts sensitive patient fields before database write. */
export function encryptAppointmentPii<T extends Partial<PiiRecord>>(data: T): T {
  const pii: Partial<PiiRecord> = {};
  for (const field of PII_FIELDS) {
    if (field in data) pii[field] = data[field] as string | null | undefined;
  }
  return { ...data, ...encryptPiiFields(pii as PiiRecord) };
}

/** Decrypts sensitive patient fields after database read. */
function decryptAppointmentPii<T extends Partial<PiiRecord>>(row: T): T {
  const pii: Partial<PiiRecord> = {};
  for (const field of PII_FIELDS) {
    if (field in row) pii[field] = row[field] as string | null | undefined;
  }
  return { ...row, ...decryptPiiFields(pii as PiiRecord) };
}

/** Minimal slice of the Drizzle client this module needs — lets tests pass a fake. */
export type IdempotentInsertClient = {
  insert: (table: typeof appointmentRequests) => {
    values: (values: Record<string, unknown>) => {
      onConflictDoNothing: (config: { target: unknown }) => {
        returning: (selection: unknown) => Promise<Array<{ id: number }>>;
      };
    };
  };
  select: (selection?: unknown) => {
    from: (table: typeof appointmentRequests) => {
      where: (condition: unknown) => {
        limit: (count: number) => Promise<Array<{ id: number }>>;
      };
    };
  };
};

/**
 * Inserts a request unless the idempotency key is already stored.
 *
 * Returns `created: false` with the existing row id on a retry, so a submission
 * that timed out on the primary and was retried against the backup — or by an
 * impatient patient double-tapping — produces one record, not two.
 */
export async function insertIdempotentAppointment(
  db: IdempotentInsertClient,
  values: Record<string, unknown>
): Promise<{ id: number; created: boolean }> {
  const [inserted] = await db
    .insert(appointmentRequests)
    .values(values)
    .onConflictDoNothing({ target: appointmentRequests.idempotencyKey })
    .returning({ id: appointmentRequests.id });

  if (inserted) return { id: inserted.id, created: true };

  // Conflict: the key exists. Read the row it belongs to.
  const [existing] = await db
    .select({ id: appointmentRequests.id })
    .from(appointmentRequests)
    .where(eq(appointmentRequests.idempotencyKey, values.idempotencyKey as string))
    .limit(1);

  if (!existing) {
    throw new Error(
      "Insert conflicted on the idempotency key but no row matched it."
    );
  }
  return { id: existing.id, created: false };
}

/**
 * Fallback identity for a submission that arrived without a client key.
 *
 * An older cached bundle (or a script) sends no `idempotencyKey`, and that is
 * exactly the traffic that can be replayed by a failover or a double-tap. The
 * same person asking for the same service at the same minute is the same
 * request, so the content itself becomes the key. Explicit keys still win.
 *
 * The 62-character truncation keeps the value inside the column: `h:` + 62.
 */
export function deriveIdempotencyKey(input: {
  fullName: string;
  contactNumber: string;
  service: string;
  preferredDate: string;
  preferredTime?: string | null;
}): string {
  const material = [
    input.fullName,
    input.contactNumber,
    input.service,
    input.preferredDate,
    input.preferredTime ?? "",
  ]
    .map(part => part.trim())
    .join("|")
    .toLowerCase();
  return `h:${createHash("sha256").update(material).digest("hex").slice(0, 62)}`;
}

export async function createAppointmentRequest(input: AppointmentRequestInput) {
  const db = requireDb(await getDb());
  const safeInput = encryptAppointmentPii({
    ...input,
    note: input.note ?? null,
    preferredTime: input.preferredTime ?? null,
    consentedAt: new Date(),
    idempotencyKey: input.idempotencyKey ?? deriveIdempotencyKey(input),
  });
  return insertIdempotentAppointment(
    db as unknown as IdempotentInsertClient,
    safeInput as unknown as Record<string, unknown>
  );
}

export async function getAppointmentRequests() {
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(appointmentRequests)
    .orderBy(desc(appointmentRequests.createdAt));
  return rows.map(decryptAppointmentPii);
}

export async function updateAppointmentRequestStatus(
  id: number,
  status: "new" | "contacted" | "closed"
) {
  const db = requireDb(await getDb());
  await db
    .update(appointmentRequests)
    .set({ status })
    .where(eq(appointmentRequests.id, id));
  const [request] = await db
    .select()
    .from(appointmentRequests)
    .where(eq(appointmentRequests.id, id))
    .limit(1);
  return request ? decryptAppointmentPii(request) : null;
}

export async function updatePatientData(
  id: number,
  data: {
    nik?: string;
    tempatLahir?: string;
    tanggalLahir?: string;
    alamatLengkap?: string;
    agama?: string;
    email?: string;
    instagramUrl?: string;
  }
) {
  const db = requireDb(await getDb());
  const safeData = encryptAppointmentPii(data);
  await db
    .update(appointmentRequests)
    .set(safeData)
    .where(eq(appointmentRequests.id, id));
  const [request] = await db
    .select()
    .from(appointmentRequests)
    .where(eq(appointmentRequests.id, id))
    .limit(1);
  return request ? decryptAppointmentPii(request) : null;
}

export async function createWhatsAppFollowUpActivity(
  input: WhatsAppFollowUpActivityInput
) {
  const db = requireDb(await getDb());
  const [request] = await db
    .select({ id: appointmentRequests.id })
    .from(appointmentRequests)
    .where(eq(appointmentRequests.id, input.appointmentRequestId))
    .limit(1);
  if (!request) throw new Error("Permintaan kunjungan tidak ditemukan.");
  const [activity] = await db
    .insert(whatsappFollowUpActivities)
    .values(input)
    .returning();
  if (!activity)
    throw new Error("Gagal merekam aktivitas tindak lanjut WhatsApp.");
  return activity;
}

export async function getWhatsAppFollowUpActivities(
  filters: WhatsAppFollowUpActivityFilters = {}
) {
  const db = requireDb(await getDb());
  const conditions: SQL[] = [];
  if (filters.messageStatus)
    conditions.push(
      eq(whatsappFollowUpActivities.messageStatus, filters.messageStatus)
    );
  if (filters.startAt)
    conditions.push(gte(whatsappFollowUpActivities.createdAt, filters.startAt));
  if (filters.endAt)
    conditions.push(lte(whatsappFollowUpActivities.createdAt, filters.endAt));

  const query = db.select().from(whatsappFollowUpActivities);
  return conditions.length
    ? query
        .where(and(...conditions))
        .orderBy(desc(whatsappFollowUpActivities.createdAt))
    : query.orderBy(desc(whatsappFollowUpActivities.createdAt));
}
