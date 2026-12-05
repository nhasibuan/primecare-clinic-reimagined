import { describe, expect, it } from "vitest";

import { appointmentInput } from "./schemas";
import {
  deriveIdempotencyKey,
  insertIdempotentAppointment,
  type IdempotentInsertClient,
} from "./repositories/appointmentRepository";

type FakeResult = { inserted: { id: number } | null; existing: { id: number } | null };

function fakeDb(result: FakeResult) {
  const calls: string[] = [];
  const db: IdempotentInsertClient = {
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            calls.push("insert");
            return result.inserted ? [result.inserted] : [];
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            calls.push("select");
            return result.existing ? [result.existing] : [];
          },
        }),
      }),
    }),
  };
  return { db, calls };
}

const baseInput = {
  fullName: "Siti Aminah",
  contactNumber: "081234567890",
  service: "Poli Umum",
  preferredDate: "2026-12-08",
  preferredHour: "9",
  preferredMinute: "30",
  preferredPeriod: "AM" as const,
  consent: true as const,
};

describe("appointmentInput.idempotencyKey", () => {
  it("accepts a v4 UUID", () => {
    const parsed = appointmentInput.safeParse({
      ...baseInput,
      idempotencyKey: "11111111-2222-4333-8444-555555555555",
    });
    expect(parsed.success).toBe(true);
  });

  it("stays optional for older clients", () => {
    expect(appointmentInput.safeParse(baseInput).success).toBe(true);
  });

  it("rejects anything that is not a UUID", () => {
    expect(
      appointmentInput.safeParse({ ...baseInput, idempotencyKey: "retry-1" }).success
    ).toBe(false);
  });
});

describe("insertIdempotentAppointment", () => {
  it("reports a fresh insert as created", async () => {
    const { db, calls } = fakeDb({ inserted: { id: 41 }, existing: null });
    await expect(
      insertIdempotentAppointment(db, { ...baseInput, idempotencyKey: "k1" })
    ).resolves.toEqual({ id: 41, created: true });
    expect(calls).toEqual(["insert"]);
  });

  it("returns the stored row instead of writing twice", async () => {
    const { db, calls } = fakeDb({ inserted: null, existing: { id: 41 } });
    await expect(
      insertIdempotentAppointment(db, { ...baseInput, idempotencyKey: "k1" })
    ).resolves.toEqual({ id: 41, created: false });
    expect(calls).toEqual(["insert", "select"]);
  });

  it("fails loudly when the conflict has no matching row", async () => {
    const { db } = fakeDb({ inserted: null, existing: null });
    await expect(
      insertIdempotentAppointment(db, { ...baseInput, idempotencyKey: "k1" })
    ).rejects.toThrow(/no row matched/i);
  });
});

describe("deriveIdempotencyKey", () => {
  const base = {
    fullName: "Siti Aminah",
    contactNumber: "081234567890",
    service: "Poli Umum",
    preferredDate: "2026-12-08",
    preferredTime: "9:30 AM",
  };

  it("is stable for the same person and slot", () => {
    expect(deriveIdempotencyKey(base)).toBe(deriveIdempotencyKey({ ...base }));
  });

  it("ignores case and surrounding whitespace", () => {
    expect(deriveIdempotencyKey({ ...base, fullName: "  siti aminah " })).toBe(
      deriveIdempotencyKey(base)
    );
  });

  it("changes when the slot changes", () => {
    expect(deriveIdempotencyKey({ ...base, preferredTime: "10:30 AM" })).not.toBe(
      deriveIdempotencyKey(base)
    );
  });

  it("fits the 64-character column", () => {
    const key = deriveIdempotencyKey(base);
    expect(key.length).toBeLessThanOrEqual(64);
    expect(key).toMatch(/^h:[0-9a-f]{62}$/);
  });
});
