/**
 * Clinic schedule read/write path backed by `opening_schedules`.
 *
 * The static map in `shared/clinicSchedule.ts` stays the fallback (and the
 * client-side source of truth for form validation) so the public site keeps
 * working when the table is empty or the database is down. The database wins
 * whenever it has at least one published row: staff must be able to change
 * opening hours without a redeploy.
 *
 * Row → map rules are pure and tested (`scheduleService.test.ts`); only
 * `loadPublicSchedule` and `saveScheduleEntry` touch the database.
 */

import { CLINIC_SCHEDULE, INDONESIAN_DAYS } from "../../shared/clinicSchedule";
import type { ClinicScheduleDay } from "../../shared/clinicSchedule";
import {
  getPublishedScheduleRows,
  getServiceIdByName,
  upsertClinicianByName,
  upsertOpeningSchedule,
} from "../repositories/clinicRepository";
import {
  getOrLoadPublic,
  PUBLIC_SCHEDULE_KEY,
} from "../publicContentCache";

export type ScheduleRow = {
  service: string;
  dayLabel: string;
  startTime: string | null;
  endTime: string | null;
  notes: string | null;
};

export type { ClinicScheduleMap } from "../../shared/clinicSchedule";

const DAY_LABELS = new Set(Object.values(INDONESIAN_DAYS));
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidDay(day: string): boolean {
  return DAY_LABELS.has(day);
}

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Folds published rows into `map[service][day] = { start, end, note }`.
 *
 * Invalid rows (unknown day, malformed or reversed hours) are skipped rather
 * than guessed at: a wrong opening time is worse than a missing one. First row
 * wins when two clinicians share the same service and day.
 */
export function buildScheduleMap(
  rows: readonly ScheduleRow[]
): Record<string, Record<string, ClinicScheduleDay>> {
  const map: Record<string, Record<string, ClinicScheduleDay>> = {};

  for (const row of rows) {
    const service = row.service?.trim();
    const day = row.dayLabel?.trim();
    const start = row.startTime?.trim() ?? "";
    const end = row.endTime?.trim() ?? "";
    if (!service || !day || !isValidDay(day)) continue;
    if (!TIME_PATTERN.test(start) || !TIME_PATTERN.test(end)) continue;
    if (toMinutes(start) >= toMinutes(end)) continue;

    map[service] ??= {};
    if (map[service][day]) continue; // deterministic: keep the first row
    map[service][day] = {
      start,
      end,
      ...(row.notes?.trim() ? { note: row.notes.trim() } : {}),
    };
  }

  return map;
}

export type ScheduleEntryInput = {
  service: string;
  doctorName?: string | null;
  dayLabel: string;
  startTime: string;
  endTime: string;
  notes?: string | null;
  isPublished?: boolean;
};

export type NormalizedScheduleEntry = {
  service: string;
  doctorName: string | null;
  dayLabel: string;
  startTime: string;
  endTime: string;
  notes: string | null;
  isPublished: boolean;
};

/**
 * Validates and normalises an admin schedule entry.
 *
 * @throws {Error} with a user-facing Indonesian message when the entry is invalid.
 */
export function normalizeScheduleEntry(
  input: ScheduleEntryInput
): NormalizedScheduleEntry {
  const service = input.service?.trim() ?? "";
  const dayLabel = input.dayLabel?.trim() ?? "";
  const startTime = input.startTime?.trim() ?? "";
  const endTime = input.endTime?.trim() ?? "";
  const notes = input.notes?.trim() || null;
  const doctorName = input.doctorName?.trim() || null;

  if (service.length < 2 || service.length > 160) {
    throw new Error("Nama layanan harus 2–160 karakter.");
  }
  if (!isValidDay(dayLabel)) {
    throw new Error("Hari tidak dikenal. Gunakan Senin–Minggu.");
  }
  if (!TIME_PATTERN.test(startTime) || !TIME_PATTERN.test(endTime)) {
    throw new Error("Jam harus berformat HH:MM (24 jam), mis. 16:30.");
  }
  if (toMinutes(startTime) >= toMinutes(endTime)) {
    throw new Error("Jam mulai harus lebih awal dari jam selesai.");
  }
  if (notes && notes.length > 200) {
    throw new Error("Catatan maksimal 200 karakter.");
  }
  if (doctorName && doctorName.length > 160) {
    throw new Error("Nama dokter maksimal 160 karakter.");
  }

  return {
    service,
    doctorName,
    dayLabel,
    startTime,
    endTime,
    notes,
    isPublished: input.isPublished ?? true,
  };
}

export type PublicSchedule = {
  map: ReturnType<typeof buildScheduleMap>;
  /** "db" when at least one published row was used, "static" otherwise. */
  source: "db" | "static";
};

/** Database-backed schedule with the static map as fallback. */
export async function loadPublicSchedule(): Promise<PublicSchedule> {
  const fallback: PublicSchedule = { map: CLINIC_SCHEDULE, source: "static" };
  try {
    // Cached 60 min (see publicContentCache); a stale entry is served on
    // database failure, and the static fallback below is never cached, so a
    // transient outage cannot pin the fallback for the TTL.
    return await getOrLoadPublic(PUBLIC_SCHEDULE_KEY, async () => {
      const rows = await getPublishedScheduleRows();
      const map = buildScheduleMap(rows);
      return Object.keys(map).length > 0
        ? { map, source: "db" as const }
        : fallback;
    });
  } catch (error) {
    console.warn(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "warn",
        component: "schedule",
        message: "falling back to the static schedule",
        error: error instanceof Error ? error.message : String(error),
      })
    );
    return fallback;
  }
}

/** Admin write path: upserts a service/day row (and the clinician by name). */
export async function saveScheduleEntry(input: ScheduleEntryInput) {
  const entry = normalizeScheduleEntry(input);
  const serviceId = await getServiceIdByName(entry.service);
  if (!serviceId) {
    throw new Error(
      `Layanan "${entry.service}" belum ada. Simpan layanan itu dulu di CMS.`
    );
  }
  const clinicianId = entry.doctorName
    ? await upsertClinicianByName(entry.doctorName)
    : null;

  return upsertOpeningSchedule({ ...entry, serviceId, clinicianId });
}
