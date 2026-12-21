import { and, asc, eq, isNull } from "drizzle-orm";
import {
  clinicProfiles,
  services,
  mediaAssets,
  whatsappSignatureTemplates,
  openingSchedules,
  clinicians,
} from "../../drizzle/schema";
import { getDb, requireDb } from "../db";
import {
  getOrLoadPublic,
  PUBLIC_CONTENT_KEY,
} from "../publicContentCache";

export type ClinicProfileInput = {
  name: string;
  tagline: string;
  address: string;
  whatsappUrl: string;
  instagramUrl?: string | null;
  captchaEnabled?: boolean;
};

export type ServiceInput = {
  id?: number;
  name: string;
  summary: string;
  imageUrl: string;
  sortOrder: number;
  isPublished: boolean;
};

export async function getPublicClinicContent() {
  return getOrLoadPublic(PUBLIC_CONTENT_KEY, loadPublicClinicContent);
}

async function loadPublicClinicContent() {
  const db = await getDb();
  if (!db) throw new Error("Database is temporarily unavailable.");
  const [profile] = await db.select().from(clinicProfiles).limit(1);
  const publicServices = await db
    .select()
    .from(services)
    .where(eq(services.isPublished, true))
    .orderBy(asc(services.sortOrder));
  return { profile: profile ?? null, services: publicServices };
}

export async function getAdminClinicContent() {
  const db = requireDb(await getDb());
  const [profile] = await db.select().from(clinicProfiles).limit(1);
  const allServices = await db
    .select()
    .from(services)
    .orderBy(asc(services.sortOrder));
  const assets = await db
    .select()
    .from(mediaAssets)
    .orderBy(asc(mediaAssets.uploadedAt));
  const [signatureTemplate] = await db
    .select()
    .from(whatsappSignatureTemplates)
    .limit(1);
  return {
    profile: profile ?? null,
    services: allServices,
    mediaAssets: assets,
    signatureTemplate: signatureTemplate ?? null,
    captchaEnabled: profile?.captchaEnabled ?? true,
  };
}

export async function saveClinicProfile(input: ClinicProfileInput) {
  const db = requireDb(await getDb());
  const [existing] = await db
    .select({ id: clinicProfiles.id })
    .from(clinicProfiles)
    .limit(1);
  if (existing) {
    await db
      .update(clinicProfiles)
      .set({ ...input, instagramUrl: input.instagramUrl ?? null })
      .where(eq(clinicProfiles.id, existing.id));
  } else {
    await db.insert(clinicProfiles).values({
      ...input,
      instagramUrl: input.instagramUrl ?? null,
      captchaEnabled: input.captchaEnabled ?? true,
    });
  }
  const [profile] = await db.select().from(clinicProfiles).limit(1);
  if (!profile) throw new Error("Gagal menyimpan profil klinik.");
  return profile;
}

export async function saveService(input: ServiceInput) {
  const db = requireDb(await getDb());
  const values = {
    name: input.name,
    summary: input.summary,
    imageUrl: input.imageUrl,
    sortOrder: input.sortOrder,
    isPublished: input.isPublished,
  };
  if (input.id) {
    await db.update(services).set(values).where(eq(services.id, input.id));
  } else {
    await db.insert(services).values(values);
  }
  const result = await db
    .select()
    .from(services)
    .orderBy(asc(services.sortOrder));
  return result;
}

export async function createMediaAsset(input: {
  storageKey: string;
  publicUrl: string;
  fileName: string;
  altText: string;
  mimeType: string;
  category: "brand" | "service" | "clinician" | "facility" | "document";
  uploadedBy: number;
}) {
  const db = requireDb(await getDb());
  await db.insert(mediaAssets).values(input);
  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.storageKey, input.storageKey))
    .limit(1);
  if (!asset) throw new Error("Gagal menyimpan aset media.");
  return asset;
}

export async function getCaptchaEnabled(): Promise<boolean> {
  const db = await getDb();
  if (!db) return true;
  const [profile] = await db
    .select({ captchaEnabled: clinicProfiles.captchaEnabled })
    .from(clinicProfiles)
    .limit(1);
  return profile?.captchaEnabled ?? true;
}

/**
 * Looks up an uploaded object by storage key.
 *
 * Returns null when the key is unknown *or* the database is unavailable: the
 * storage proxy then answers 404 and refuses to sign anything, which is the
 * fail-closed behaviour we want for an unauthenticated route.
 */
export async function getMediaAssetByStorageKey(storageKey: string) {
  const db = await getDb();
  if (!db) return null;
  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.storageKey, storageKey))
    .limit(1);
  return asset ?? null;
}

/** Published opening hours joined to their service, oldest row first. */
export async function getPublishedScheduleRows(): Promise<
  {
    service: string;
    dayLabel: string;
    startTime: string | null;
    endTime: string | null;
    notes: string | null;
  }[]
> {
  const db = requireDb(await getDb());
  return db
    .select({
      service: services.name,
      dayLabel: openingSchedules.dayLabel,
      startTime: openingSchedules.startTime,
      endTime: openingSchedules.endTime,
      notes: openingSchedules.notes,
    })
    .from(openingSchedules)
    .innerJoin(services, eq(openingSchedules.serviceId, services.id))
    .where(
      and(
        eq(openingSchedules.isPublished, true),
        eq(services.isPublished, true)
      )
    )
    .orderBy(asc(openingSchedules.id));
}

/**
 * Admin view of opening-hours rows, including unpublished ones, with the
 * service/clinician names resolved for display.
 */
export async function getAdminScheduleRows() {
  const db = requireDb(await getDb());
  return db
    .select({
      id: openingSchedules.id,
      service: services.name,
      doctorName: clinicians.name,
      dayLabel: openingSchedules.dayLabel,
      startTime: openingSchedules.startTime,
      endTime: openingSchedules.endTime,
      notes: openingSchedules.notes,
      isPublished: openingSchedules.isPublished,
      updatedAt: openingSchedules.updatedAt,
    })
    .from(openingSchedules)
    .leftJoin(services, eq(openingSchedules.serviceId, services.id))
    .leftJoin(clinicians, eq(openingSchedules.clinicianId, clinicians.id))
    .orderBy(asc(services.name), asc(openingSchedules.dayLabel));
}

/** Resolves a service by its display name (exact match); null when absent. */
export async function getServiceIdByName(name: string): Promise<number | null> {
  const db = requireDb(await getDb());
  const [row] = await db
    .select({ id: services.id })
    .from(services)
    .where(eq(services.name, name))
    .limit(1);
  return row?.id ?? null;
}

/** Finds a clinician by name, creating a published one when missing. */
export async function upsertClinicianByName(name: string): Promise<number> {
  const db = requireDb(await getDb());
  const [existing] = await db
    .select({ id: clinicians.id })
    .from(clinicians)
    .where(eq(clinicians.name, name))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(clinicians)
    .values({ name, isPublished: true })
    .returning({ id: clinicians.id });
  if (!created) throw new Error("Gagal menyimpan data dokter.");
  return created.id;
}

/**
 * Inserts or updates one opening-hours row.
 *
 * Identity is (service, day, clinician): saving the same shift twice updates
 * it instead of creating duplicates, so the admin form is idempotent.
 */
export async function upsertOpeningSchedule(input: {
  serviceId: number;
  clinicianId: number | null;
  dayLabel: string;
  startTime: string;
  endTime: string;
  notes: string | null;
  isPublished: boolean;
}) {
  const db = requireDb(await getDb());
  return db.transaction(async tx => {
    const [existing] = await tx
      .select({ id: openingSchedules.id })
      .from(openingSchedules)
      .where(
        and(
          eq(openingSchedules.serviceId, input.serviceId),
          eq(openingSchedules.dayLabel, input.dayLabel),
          input.clinicianId === null
            ? isNull(openingSchedules.clinicianId)
            : eq(openingSchedules.clinicianId, input.clinicianId)
        )
      )
      .limit(1);

    if (existing) {
      await tx
        .update(openingSchedules)
        .set({
          startTime: input.startTime,
          endTime: input.endTime,
          notes: input.notes,
          isPublished: input.isPublished,
        })
        .where(eq(openingSchedules.id, existing.id));
      return { id: existing.id, created: false } as const;
    }

    const [created] = await tx
      .insert(openingSchedules)
      .values({
        serviceId: input.serviceId,
        clinicianId: input.clinicianId,
        dayLabel: input.dayLabel,
        startTime: input.startTime,
        endTime: input.endTime,
        notes: input.notes,
        isPublished: input.isPublished,
      })
      .returning({ id: openingSchedules.id });
    if (!created) throw new Error("Gagal menyimpan jadwal.");
    return { id: created.id, created: true } as const;
  });
}

export async function getWhatsAppSignatureTemplate(): Promise<string> {
  const db = await getDb();
  if (!db) return "";
  const [template] = await db
    .select({ content: whatsappSignatureTemplates.content })
    .from(whatsappSignatureTemplates)
    .limit(1);
  return template?.content ?? "";
}

export async function saveWhatsAppSignatureTemplate(
  content: string,
  updatedBy: number
) {
  const db = requireDb(await getDb());
  const [existing] = await db
    .select({ id: whatsappSignatureTemplates.id })
    .from(whatsappSignatureTemplates)
    .limit(1);
  if (existing) {
    await db
      .update(whatsappSignatureTemplates)
      .set({ content, updatedBy })
      .where(eq(whatsappSignatureTemplates.id, existing.id));
  } else {
    await db.insert(whatsappSignatureTemplates).values({ content, updatedBy });
  }
  const [template] = await db
    .select()
    .from(whatsappSignatureTemplates)
    .limit(1);
  if (!template)
    throw new Error("Gagal menyimpan template tanda tangan WhatsApp.");
  return template;
}

/**
 * Enables or disables the Turnstile CAPTCHA gate for the public appointment
 * form.  Throws NOT_FOUND (via TRPCError-friendly message) when no clinic
 * profile has been created yet — callers in the admin router translate this
 * to a 404 response.
 *
 * Returns the updated `captchaEnabled` value so callers can echo it back
 * without an additional round-trip.
 */
export async function toggleCaptchaEnabled(
  enabled: boolean
): Promise<{ profileId: number; enabled: boolean }> {
  const db = requireDb(await getDb());
  const [profile] = await db
    .select({ id: clinicProfiles.id })
    .from(clinicProfiles)
    .limit(1);
  if (!profile) throw new Error("Profil klinik tidak ditemukan.");
  await db
    .update(clinicProfiles)
    .set({ captchaEnabled: enabled })
    .where(eq(clinicProfiles.id, profile.id));
  return { profileId: profile.id, enabled };
}
