import { and, asc, desc, eq, sql } from "drizzle-orm";
import { queueEntries, osdSettings } from "../../drizzle/schema";
import { getDb, requireDb } from "../db";
import { decryptPii, encryptPii } from "../encryption";
import { getTodayDateString, redactName } from "../utils/queueUtils";

export async function getQueueEntries(date?: string) {
  const db = requireDb(await getDb());
  const targetDate = date ?? getTodayDateString();
  const rows = await db
    .select()
    .from(queueEntries)
    .where(eq(queueEntries.queueDate, targetDate))
    .orderBy(asc(queueEntries.queueNumber));
  // patientName is encrypted at rest; decrypt for staff views. The public OSD
  // path re-redacts the decrypted name (see getPublicQueueEntries).
  return rows.map(row => ({
    ...row,
    patientName: decryptPii(row.patientName) ?? "",
  }));
}

export async function getPublicQueueEntries(date?: string) {
  const entries = await getQueueEntries(date);
  return entries.map(entry => ({
    ...entry,
    patientName: redactName(entry.patientName),
  }));
}

export async function getActiveQueueNumber(date?: string): Promise<number> {
  const db = requireDb(await getDb());
  const targetDate = date ?? getTodayDateString();
  const [serving] = await db
    .select({ queueNumber: queueEntries.queueNumber })
    .from(queueEntries)
    .where(
      and(
        eq(queueEntries.queueDate, targetDate),
        eq(queueEntries.status, "serving")
      )
    )
    .orderBy(desc(queueEntries.queueNumber))
    .limit(1);
  if (serving) return serving.queueNumber;
  const [nextWaiting] = await db
    .select({ queueNumber: queueEntries.queueNumber })
    .from(queueEntries)
    .where(
      and(
        eq(queueEntries.queueDate, targetDate),
        eq(queueEntries.status, "waiting")
      )
    )
    .orderBy(asc(queueEntries.queueNumber))
    .limit(1);
  return nextWaiting?.queueNumber ?? 0;
}

export async function addQueueEntry(input: {
  patientName: string;
  poli: string;
  doctorName: string;
  appointmentRequestId?: number;
}) {
  const db = requireDb(await getDb());
  const today = getTodayDateString();

  // Numbering is serialized per day with a transaction-scoped advisory lock.
  // Without it, two admins adding a patient at the same time read the same
  // MAX(queueNumber) and issue the same number to two people. The lock is
  // released automatically when the transaction ends (commit or rollback).
  return db.transaction(async tx => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`queue:${today}`}))`
    );

    if (input.appointmentRequestId) {
      const [existing] = await tx
        .select({ id: queueEntries.id, queueNumber: queueEntries.queueNumber })
        .from(queueEntries)
        .where(
          eq(queueEntries.appointmentRequestId, input.appointmentRequestId)
        )
        .limit(1);
      if (existing) {
        return { queueNumber: existing.queueNumber, duplicate: true };
      }
    }

    const [last] = await tx
      .select({ queueNumber: queueEntries.queueNumber })
      .from(queueEntries)
      .where(eq(queueEntries.queueDate, today))
      .orderBy(desc(queueEntries.queueNumber))
      .limit(1);
    const nextNumber = (last?.queueNumber ?? 0) + 1;
    await tx.insert(queueEntries).values({
      queueNumber: nextNumber,
      patientName: encryptPii(input.patientName) ?? input.patientName,
      poli: input.poli,
      doctorName: input.doctorName,
      appointmentRequestId: input.appointmentRequestId ?? null,
      status: "waiting",
      queueDate: today,
    });
    return { queueNumber: nextNumber, duplicate: false };
  });
}

export async function callQueueEntry(id: number) {
  const db = requireDb(await getDb());
  const [entry] = await db
    .select()
    .from(queueEntries)
    .where(eq(queueEntries.id, id))
    .limit(1);
  if (!entry) throw new Error("Entri antrean tidak ditemukan.");
  if (entry.status !== "waiting")
    throw new Error("Entri antrean sudah dipanggil atau selesai.");
  await db
    .update(queueEntries)
    .set({ status: "serving" })
    .where(eq(queueEntries.id, id));
  return { success: true };
}

export async function completeQueueEntry(id: number) {
  const db = requireDb(await getDb());
  const [entry] = await db
    .select()
    .from(queueEntries)
    .where(eq(queueEntries.id, id))
    .limit(1);
  if (!entry) throw new Error("Entri antrean tidak ditemukan.");
  await db
    .update(queueEntries)
    .set({ status: "done" })
    .where(eq(queueEntries.id, id));
  return { success: true };
}

export async function skipQueueEntry(id: number) {
  const db = requireDb(await getDb());
  const [entry] = await db
    .select()
    .from(queueEntries)
    .where(eq(queueEntries.id, id))
    .limit(1);
  if (!entry) throw new Error("Entri antrean tidak ditemukan.");
  await db
    .update(queueEntries)
    .set({ status: "skipped" })
    .where(eq(queueEntries.id, id));
  return { success: true };
}

export async function resetQueue() {
  const db = requireDb(await getDb());
  const today = getTodayDateString();
  // Count before deleting so the audit trail records the blast radius of the
  // reset (rows are removed permanently; there is no restore).
  const doomed = await db
    .select({ id: queueEntries.id })
    .from(queueEntries)
    .where(eq(queueEntries.queueDate, today));
  await db.delete(queueEntries).where(eq(queueEntries.queueDate, today));
  return { success: true, deletedCount: doomed.length };
}

export async function getOsdSettings() {
  const db = requireDb(await getDb());
  const [settings] = await db.select().from(osdSettings).limit(1);
  if (!settings) {
    await db.insert(osdSettings).values({
      runningText:
        "Selamat datang di Klinik Berkat Insani. Mohon menunggu hingga nomor antrean Anda dipanggil.",
      youtubeUrl: "",
    });
    const [created] = await db.select().from(osdSettings).limit(1);
    if (!created) throw new Error("Gagal membuat pengaturan OSD.");
    return created;
  }
  return settings;
}

export async function updateOsdSettings(input: {
  runningText?: string;
  youtubeUrl?: string;
}) {
  const db = requireDb(await getDb());
  const [settings] = await db.select().from(osdSettings).limit(1);
  if (!settings) {
    await db.insert(osdSettings).values({
      runningText:
        input.runningText ??
        "Selamat datang di Klinik Berkat Insani. Mohon menunggu hingga nomor antrean Anda dipanggil.",
      youtubeUrl: input.youtubeUrl ?? "",
    });
  } else {
    const updates: Record<string, string> = {};
    if (input.runningText !== undefined)
      updates.runningText = input.runningText;
    if (input.youtubeUrl !== undefined) updates.youtubeUrl = input.youtubeUrl;
    if (Object.keys(updates).length > 0) {
      await db
        .update(osdSettings)
        .set(updates)
        .where(eq(osdSettings.id, settings.id));
    }
  }
  return getOsdSettings();
}
