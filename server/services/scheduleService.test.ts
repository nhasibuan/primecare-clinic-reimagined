import { describe, expect, it } from "vitest";
import {
  buildScheduleMap,
  normalizeScheduleEntry,
  type ScheduleRow,
} from "./scheduleService";

const row = (over: Partial<ScheduleRow> = {}): ScheduleRow => ({
  service: "Poli Umum",
  dayLabel: "Senin",
  startTime: "09:00",
  endTime: "21:00",
  notes: null,
  ...over,
});

describe("buildScheduleMap", () => {
  it("folds rows into service → day → hours", () => {
    const map = buildScheduleMap([row()]);
    expect(map["Poli Umum"]["Senin"]).toEqual({ start: "09:00", end: "21:00" });
  });

  it("keeps the note only when it has content", () => {
    expect(
      buildScheduleMap([row({ notes: "Sesuai perjanjian" })])["Poli Umum"][
        "Senin"
      ]
    ).toEqual({ start: "09:00", end: "21:00", note: "Sesuai perjanjian" });
    expect(
      buildScheduleMap([row({ notes: "   " })])["Poli Umum"]["Senin"]
    ).toEqual({ start: "09:00", end: "21:00" });
  });

  it("skips malformed, reversed, and unknown-day rows instead of guessing", () => {
    const map = buildScheduleMap([
      row({ dayLabel: "Funday" }),
      row({ startTime: "9:00" }),
      row({ startTime: "21:00", endTime: "09:00" }),
      row({ endTime: null }),
    ]);
    expect(map).toEqual({});
  });

  it("is deterministic when two clinicians share a service and day", () => {
    const map = buildScheduleMap([
      row({ startTime: "09:00", endTime: "12:00" }),
      row({ startTime: "16:00", endTime: "21:00" }),
    ]);
    expect(map["Poli Umum"]["Senin"]).toEqual({ start: "09:00", end: "12:00" });
  });

  it("does not mutate or drop distinct services", () => {
    const map = buildScheduleMap([
      row(),
      row({ service: "Poli Gigi", dayLabel: "Selasa", startTime: "16:30" }),
    ]);
    expect(Object.keys(map).sort()).toEqual(["Poli Gigi", "Poli Umum"]);
  });
});

describe("normalizeScheduleEntry", () => {
  const base = {
    service: "Poli Umum",
    dayLabel: "Senin",
    startTime: "09:00",
    endTime: "21:00",
  } as const;

  it("normalises whitespace and defaults to published", () => {
    const entry = normalizeScheduleEntry({
      ...base,
      service: "  Poli Umum  ",
      notes: "  ",
      doctorName: "  ",
    });
    expect(entry).toMatchObject({
      service: "Poli Umum",
      notes: null,
      doctorName: null,
      isPublished: true,
    });
  });

  it.each([
    [{ ...base, dayLabel: "Sunday" }, /Hari tidak dikenal/],
    [{ ...base, startTime: "7:00" }, /HH:MM/],
    [{ ...base, startTime: "21:00", endTime: "09:00" }, /lebih awal/],
    [{ ...base, service: "x" }, /2–160/],
    [{ ...base, notes: "a".repeat(201) }, /200 karakter/],
  ])("rejects invalid input %#", (input, message) => {
    expect(() => normalizeScheduleEntry(input as never)).toThrow(message);
  });
});
