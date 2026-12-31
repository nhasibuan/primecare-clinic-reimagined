/**
 * SIPOLI — deterministic clinic-schedule assistant (Cache-Augmented, no LLM needed).
 *
 * Principle 0: the schedule is data, not model opinion. Every answer below is
 * computed from the published schedule map and the WITA clock; the static
 * schedule is only the fallback. The LLM paraphrase step is optional and its
 * output must pass the paraphrase fact gate before it is shown.
 */

import { CLINIC_SCHEDULE, INDONESIAN_DAYS } from "../clinicSchedule";
import type { ClinicScheduleDay, ClinicScheduleMap } from "../clinicSchedule";

export const WITA_TIME_ZONE = "Asia/Makassar";
export const WHATSAPP_URL = "https://wa.me/6285215862526";

export type PoliMeta = {
  name: string;
  short: string;
  doctor: string;
  aliases: RegExp;
};

export const POLI: PoliMeta[] = [
  {
    name: "Poli Umum",
    short: "Umum",
    doctor: "dr. Suriani",
    aliases: /\b(umum|poli umum)\b/i,
  },
  {
    name: "Poli Penyakit Dalam",
    short: "Penyakit Dalam",
    doctor: "dr. Vera Bahar, Sp.PD",
    aliases: /\b(penyakit dalam|interna|pd)\b/i,
  },
  {
    name: "Poli Gigi",
    short: "Gigi",
    doctor: "drg. Ulia Idiantoro",
    aliases: /\b(gigi|dental|drg)\b/i,
  },
  {
    name: "Poli Kandungan",
    short: "Kandungan",
    doctor: "dr. Syaiful Aspiannur Sp.OG",
    aliases: /\b(kandungan|obgyn|usg|kehamilan|hamil)\b/i,
  },
  {
    name: "Poli Bedah Ringan",
    short: "Bedah Ringan",
    doctor: "dr. Uwais Sp.B",
    aliases: /\b(bedah ringan|bedah|operasi)\b/i,
  },
];

const DAY_NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const MONTH_NAMES = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const EMERGENCY =
  /nyeri dada|sesak|pingsan|perdarahan|kejang|darurat|kecelakaan|stroke|tidak sadarkan|sesak napas/i;
const MEDICAL =
  /dosis|resep|diagnos|obat apa|obat untuk|gejala saya|sakit apa|apakah saya|hasil usg saya|berapa tablet|antibiotik/i;
const SCHEDULE_WORDS =
  /jadwal|buka|tutup|jam|poli|praktik|praktek|besok|lusa|hari ini|sekarang|senin|selasa|rabu|kamis|jumat|sabtu|minggu|dokter|layanan|antre|daftar/i;

export type WitaClock = {
  iso: string;
  dow: number;
  dayName: string;
  minutes: number;
  hour: number;
  minute: number;
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function dateFromIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function isoFromDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addDays(iso: string, days: number): string {
  const date = dateFromIso(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return isoFromDate(date);
}

/** Reads the WITA wall clock for a given instant. */
export function witaClock(now: Date): WitaClock {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: WITA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .reduce<Record<string, string>>((acc, part) => {
      acc[part.type] = part.value;
      return acc;
    }, {});

  const iso = `${parts.year}-${parts.month}-${parts.day}`;
  const date = dateFromIso(iso);
  const dow = date.getUTCDay();
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  return {
    iso,
    dow,
    dayName: DAY_NAMES[dow],
    hour,
    minute,
    minutes: hour * 60 + minute,
  };
}

export function formatMinutes(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}.${pad(minutes % 60)}`;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
}

export function humanDate(iso: string): string {
  const date = dateFromIso(iso);
  return `${DAY_NAMES[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export type DaySchedule = ClinicScheduleDay;

export function scheduleFor(
  poliName: string,
  dayName: string,
  scheduleMap: ClinicScheduleMap = CLINIC_SCHEDULE
): DaySchedule | null {
  return scheduleMap[poliName]?.[dayName] ?? null;
}

export type PoliStatus = {
  poli: string;
  doctor: string;
  dayName: string;
  dateIso: string;
  hasSchedule: boolean;
  isOpen: boolean;
  start?: string;
  end?: string;
  next?: { dayName: string; dateIso: string; start?: string; end?: string };
};

/** Status of one poli at a given instant (today) or on a future day. */
export function statusFor(
  poli: PoliMeta,
  now: Date,
  offsetDays = 0,
  scheduleMap: ClinicScheduleMap = CLINIC_SCHEDULE
): PoliStatus {
  const clock = witaClock(now);
  const dateIso = offsetDays === 0 ? clock.iso : addDays(clock.iso, offsetDays);
  const dow = dateFromIso(dateIso).getUTCDay();
  const dayName = DAY_NAMES[dow];
  const schedule = scheduleFor(poli.name, dayName, scheduleMap);

  // Without fixed hours (by appointment only) the poli is never "open now":
  // availability has to be confirmed by staff.
  const isOpen =
    offsetDays === 0 &&
    !!schedule?.start &&
    !!schedule?.end &&
    clock.minutes >= toMinutes(schedule.start) &&
    clock.minutes < toMinutes(schedule.end);

  return {
    poli: poli.name,
    doctor: poli.doctor,
    dayName,
    dateIso,
    hasSchedule: !!schedule,
    isOpen,
    start: schedule?.start,
    end: schedule?.end,
    next: schedule ? undefined : nextOpening(poli, now, offsetDays, false, scheduleMap),
  };
}

/** First scheduled day after the reference day (0–7 days ahead). */
export function nextOpening(
  poli: PoliMeta,
  now: Date,
  offsetDays = 0,
  includeToday = false,
  scheduleMap: ClinicScheduleMap = CLINIC_SCHEDULE
): { dayName: string; dateIso: string; start?: string; end?: string } | undefined {
  const clock = witaClock(now);
  const firstStep = includeToday ? 0 : offsetDays + 1;
  for (let step = firstStep; step <= offsetDays + 8; step += 1) {
    const iso = addDays(clock.iso, step);
    const dayName = DAY_NAMES[dateFromIso(iso).getUTCDay()];
    const schedule = scheduleFor(poli.name, dayName, scheduleMap);
    if (!schedule) continue;
    // Today only counts while the poli has not closed yet.
    if (step === 0 && schedule.end && clock.minutes >= toMinutes(schedule.end))
      continue;
    return {
      dayName,
      dateIso: iso,
      start: schedule.start,
      end: schedule.end,
    };
  }
  return undefined;
}

export function openPoli(
  now: Date,
  offsetDays = 0,
  scheduleMap: ClinicScheduleMap = CLINIC_SCHEDULE
): PoliStatus[] {
  return POLI.map(poli => statusFor(poli, now, offsetDays, scheduleMap)).filter(
    status => status.isOpen
  );
}

function rangeLabel(schedule: DaySchedule): string {
  if (!schedule.start || !schedule.end) {
    return schedule.note ? schedule.note.toLowerCase() : "sesuai perjanjian";
  }
  return `${schedule.start.replace(":", ".")}–${schedule.end.replace(":", ".")}`;
}

/** "pukul 09.00–21.00 WITA" when hours exist, else "sesuai perjanjian". */
function openPhrase(schedule: DaySchedule): string {
  if (!schedule.start || !schedule.end) return rangeLabel(schedule);
  return `pukul ${rangeLabel(schedule)} WITA`;
}

function poliListLabel(statuses: PoliStatus[]): string {
  return statuses
    .map(
      status =>
        `${status.poli} (${rangeLabel({ start: status.start, end: status.end })})`
    )
    .join(", ");
}

function weeklySummary(poli: PoliMeta, scheduleMap: ClinicScheduleMap): string {
  const days = scheduleMap[poli.name] ?? {};
  const openDays = DAY_NAMES.filter(day => days[day]);
  const closed = DAY_NAMES.filter(day => !days[day]);
  const timed = openDays.filter(day => days[day].start && days[day].end);
  const byAppointment = openDays.filter(day => !days[day].start || !days[day].end);

  const clauses: string[] = [];
  if (timed.length > 0) {
    const entries = timed.map(day => `${day} ${rangeLabel(days[day])}`);
    clauses.push(`${entries.join("; ")} WITA`);
  }

  // Days with a note but no hours collapse into one clause instead of
  // repeating "sesuai perjanjian" for every weekday.
  if (byAppointment.length > 0) {
    const note = days[byAppointment[0]].note ?? "Sesuai perjanjian";
    const scope =
      byAppointment.length === 7 ? "Setiap hari" : byAppointment.join(", ");
    clauses.push(`${scope} ${note.toLowerCase()}`);
  }

  const head = `${poli.name} — ${poli.doctor}`;
  const parts = [
    clauses.length > 0 ? `${head}: ${clauses.join("; ")}.` : `${head}.`,
  ];
  if (closed.length > 0) parts.push(`Tutup: ${closed.join(", ")}.`);
  return parts.join(" ");
}

function daySummary(
  now: Date,
  offsetDays: number,
  scheduleMap: ClinicScheduleMap
): string {
  const clock = witaClock(now);
  const dateIso = offsetDays === 0 ? clock.iso : addDays(clock.iso, offsetDays);
  const dayName = DAY_NAMES[dateFromIso(dateIso).getUTCDay()];
  const open = POLI.map(poli => statusFor(poli, now, offsetDays, scheduleMap)).filter(
    status => (offsetDays === 0 ? status.isOpen : status.hasSchedule)
  );
  const label =
    offsetDays === 0
      ? `Sekarang ${dayName}, ${clock.hour}.${pad(clock.minute)} WITA.`
      : `${dayName}, ${humanDate(dateIso).split(", ")[1]}.`;

  if (open.length === 0) {
    return `${label} Tidak ada poli yang buka.`;
  }
  return `${label} Yang buka: ${poliListLabel(open)}.`;
}

export type AssistantIntent =
  | "emergency"
  | "medical"
  | "status"
  | "poli_status"
  | "poli_week"
  | "weekday_list"
  | "day_list"
  | "out_of_domain"
  | "fallback";

export type AssistantAnswer = {
  answer: string;
  intent: AssistantIntent;
};

/** Extracts only known public schedule terms; never returns arbitrary input. */
export function canonicalScheduleQuery(
  question: string,
  intent: AssistantIntent
): string {
  const poliNames = POLI.filter(poli => poli.aliases.test(question)).map(
    poli => poli.name
  );
  const days = DAY_NAMES.filter(day =>
    new RegExp(`\\b${day}\\b`, "i").test(question)
  );
  const relativeDays = ["besok", "lusa"].filter(term =>
    new RegExp(`\\b${term}\\b`, "i").test(question)
  );
  return [intent, ...poliNames, ...days, ...relativeDays].join("|");
}

const DISCLAIMER = "Info ini hanya jadwal praktik, bukan saran medis.";

export function answerQuestion(
  question: string,
  now: Date,
  scheduleMap: ClinicScheduleMap = CLINIC_SCHEDULE
): AssistantAnswer {
  const q = question.trim();
  if (!q) {
    return {
      intent: "fallback",
      answer: `Silakan tanya jadwal 5 poli kami. ${DISCLAIMER}`,
    };
  }

  if (EMERGENCY.test(q)) {
    return {
      intent: "emergency",
      answer:
        "Ini bukan layanan darurat. Untuk nyeri dada, sesak napas, perdarahan, kejang, atau kondisi gawat lain, segera hubungi IGD terdekat atau 119. Klinik hanya melayani jadwal praktik.",
    };
  }

  if (MEDICAL.test(q)) {
    return {
      intent: "medical",
      answer:
        "Saya hanya bisa membantu jadwal praktik, bukan diagnosis, dosis, atau resep. Silakan konsultasikan langsung ke dokter pada jam poli. " +
        DISCLAIMER,
    };
  }

  const poli = POLI.find(item => item.aliases.test(q));
  const offset = /besok/i.test(q) ? 1 : /lusa/i.test(q) ? 2 : 0;
  const weekContext = /\bminggu\s+(ini|depan)\b/i.test(q);

  // Specific weekday mentioned in the question (Minggu = Sunday unless "minggu ini/depan").
  let weekday: number | null = null;
  const dayMatch = q.match(/\b(senin|selasa|rabu|kamis|jumat|sabtu)\b/i);
  if (dayMatch) {
    weekday = ["senin", "selasa", "rabu", "kamis", "jumat", "sabtu"].indexOf(
      dayMatch[1].toLowerCase()
    ) + 1;
  } else if (!weekContext && /\bminggu\b/i.test(q) && !/besok|lusa/i.test(q)) {
    weekday = 0;
  }

  if (poli) {
    if (weekday !== null) {
      const dayName = DAY_NAMES[weekday];
      const schedule = scheduleFor(poli.name, dayName, scheduleMap);
      if (schedule) {
        return {
          intent: "poli_status",
          answer: `${poli.name} buka hari ${dayName} ${openPhrase(schedule)}.`,
        };
      }
      const next = nextOpening(poli, now, 0, true, scheduleMap);
      return {
        intent: "poli_status",
        answer:
          `${poli.name} tutup hari ${dayName}.` +
          (next
            ? ` Jadwal berikutnya: ${next.dayName} ${openPhrase(next)}.`
            : ""),
      };
    }

    if (offset > 0) {
      const status = statusFor(poli, now, offset, scheduleMap);
      const label = offset === 1 ? "Besok" : "Lusa";
      if (status.hasSchedule) {
        return {
          intent: "poli_status",
          answer: `${label} (${status.dayName}) ${poli.name} buka ${openPhrase({ start: status.start, end: status.end })}.`,
        };
      }
      return {
        intent: "poli_status",
        answer: `${label} (${status.dayName}) ${poli.name} tutup. ${weeklySummary(poli, scheduleMap)}`,
      };
    }

    if (/sekarang|masih buka|sudah buka|sedang buka|buka\?|buka sekarang/i.test(q)) {
      const status = statusFor(poli, now, 0, scheduleMap);
      const clock = witaClock(now);
      if (status.isOpen) {
        return {
          intent: "poli_status",
          answer: `Ya, ${poli.name} buka sekarang (${status.dayName}, ${clock.hour}.${pad(clock.minute)} WITA) sampai ${status.end!.replace(":", ".")} WITA.`,
        };
      }
      if (status.hasSchedule) {
        return {
          intent: "poli_status",
          answer: `Belum buka. ${poli.name} hari ${status.dayName} buka ${openPhrase({ start: status.start, end: status.end })}.`,
        };
      }
      return {
        intent: "poli_status",
        answer:
          `${poli.name} tutup hari ${status.dayName}.` +
          (status.next
          ? ` Jadwal berikutnya: ${status.next.dayName} ${openPhrase(status.next)}.`
            : ""),
      };
    }

    return { intent: "poli_week", answer: weeklySummary(poli, scheduleMap) };
  }

  if (weekday !== null) {
    const dayName = DAY_NAMES[weekday];
    const open = POLI.filter(poliItem => scheduleFor(poliItem.name, dayName, scheduleMap)).map(poliItem => ({
      poli: poliItem.name,
      schedule: scheduleFor(poliItem.name, dayName, scheduleMap)!,
    }));
    if (open.length === 0) {
      return { intent: "weekday_list", answer: `Hari ${dayName} tidak ada poli yang buka.` };
    }
    return {
      intent: "weekday_list",
      answer: `Hari ${dayName} yang buka: ${open
        .map(item => `${item.poli} (${rangeLabel(item.schedule)})`)
        .join(", ")}.`,
    };
  }

  if (offset > 0 || SCHEDULE_WORDS.test(q)) {
    const base = daySummary(now, offset, scheduleMap);
    if (offset === 0 && openPoli(now, 0, scheduleMap).length === 0) {
      const clock = witaClock(now);
      const upcoming = POLI.map(poliItem => statusFor(poliItem, now, 0, scheduleMap))
        .filter(status => !status.isOpen && status.next)
        .sort((a, b) => (a.next!.dateIso < b.next!.dateIso ? -1 : 1))[0];
      return {
        intent: "status",
        answer:
          `${base} Sekarang ${clock.hour}.${pad(clock.minute)} WITA, semua poli sudah tutup.` +
          (upcoming
            ? ` Berikutnya: ${upcoming.poli} ${upcoming.next!.dayName} ${rangeLabel(upcoming.next!)} WITA.`
            : ""),
      };
    }
    return { intent: "status", answer: base };
  }

  return {
    intent: "out_of_domain",
    answer: `Saya hanya menjawab jadwal 5 poli Klinik Berkat Insani. Untuk hal lain, hubungi WhatsApp klinik: ${WHATSAPP_URL}`,
  };
}

/**
 * Anti-hallucination guard for any free-text answer (e.g. an LLM paraphrase):
 * every clock time it names must exist in the schedule data.
 */
export function validateAgainstPack(text: string): boolean {
  const allowed = new Set<string>();
  for (const days of Object.values(CLINIC_SCHEDULE)) {
    for (const schedule of Object.values(days)) {
      if (schedule.start) allowed.add(schedule.start.replace(":", "."));
      if (schedule.end) allowed.add(schedule.end.replace(":", "."));
    }
  }
  const times = text.match(/\b([01]?\d|2[0-3])[.:]([0-5]\d)\b/g) ?? [];
  return times.every(token => allowed.has(token.replace(/^(\d)\./, "0$1.")));
}

/** Static knowledge pack (±400 tokens) for a future LLM paraphrase layer. */
export function buildKnowledgePack(
  now: Date,
  scheduleMap: ClinicScheduleMap = CLINIC_SCHEDULE
): string {
  const clock = witaClock(now);
  const lines = POLI.map(poli => {
    const days = scheduleMap[poli.name] ?? {};
    const entries = DAY_NAMES.filter(day => days[day]).map(
      day => `${day} ${rangeLabel(days[day])}`
    );
    return `- ${poli.short} — ${poli.doctor}: ${entries.join("; ")} WITA.`;
  });
  return [
    `JADWAL KLINIK BERKAT INSANI (WITA/Asia/Makassar). Hari ini: ${clock.dayName}, ${clock.iso}.`,
    "Aturan: jawab HANYA dari data ini; bahasa Indonesia; singkat; tanpa saran medis;",
    "jika di luar jadwal, katakan tidak tahu dan arahkan ke WhatsApp klinik.",
    ...lines,
    "Catatan: jam tutup berarti layanan berakhir tepat pukul itu (21.00 = sudah tutup).",
    "Kontak darurat: IGD terdekat / 119. Bot ini bukan layanan medis.",
  ].join("\n");
}

export const FAQ_QUESTIONS = [
  "Poli apa yang buka sekarang?",
  "Gigi buka hari Sabtu?",
  "Kandungan buka hari apa?",
  "Besok poli apa yang buka?",
  "Jam berapa Poli Umum tutup?",
] as const;

export { INDONESIAN_DAYS };