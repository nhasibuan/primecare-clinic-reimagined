import { afterAll, describe, expect, it } from "vitest";
import { _resetKeyCache } from "../encryption";
import {
  compareCounts,
  transformAll,
  transformAppointment,
  transformQueueEntry,
  transformUser,
} from "./legacyImport";

const apRow = {
  id: 12,
  fullName: "Siti Aminah",
  contactNumber: "081234567890",
  service: "Poli Gigi",
  preferredDate: "2026-10-02",
  preferredTime: "16:30",
  note: null,
  status: "contacted",
  createdAt: "2026-10-01 03:15:00",
  updatedAt: "2026-10-01 04:00:00",
  consentedAt: "2026-10-01 03:15:00",
  nik: "6301010101900001",
  alamatLengkap: "Jl. Ahmad Yani KM 296",
};

describe("legacy appointment import", () => {
  it("maps a MySQL row and keeps the id", () => {
    const result = transformAppointment(apRow);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.id).toBe(12);
    expect(result.value.preferredTime).toBe("16:30");
    expect(result.value.createdAt.toISOString()).toBe(
      "2026-10-01T03:15:00.000Z"
    );
    expect(result.value.status).toBe("contacted");
  });

  it("re-encrypts PII with the current key instead of storing plaintext", () => {
    const saved = process.env.PII_ENCRYPTION_KEY;
    process.env.PII_ENCRYPTION_KEY = "k".repeat(40);
    _resetKeyCache();
    try {
      const result = transformAppointment(apRow);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.fullName).toMatch(/^v1:/);
      expect(result.value.nik).toMatch(/^v1:/);
      expect(result.value.service).toBe("Poli Gigi"); // not PII
    } finally {
      if (saved === undefined) delete process.env.PII_ENCRYPTION_KEY;
      else process.env.PII_ENCRYPTION_KEY = saved;
      _resetKeyCache();
    }
  });

  it("preserves an existing v1: envelope instead of double-encrypting it", () => {
    const envelope = "v1:3//eh8Vgj8m6pj29:n5NJJvIYRm6IX7qz3dYVPRh0ofUNgEIz4G4=";
    const result = transformAppointment({ ...apRow, tanggalLahir: envelope });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tanggalLahir).toBe(envelope);
  });

  it("rejects rather than guesses: unknown status / bad date / no name", () => {
    for (const [row, reason] of [
      [{ ...apRow, status: "pending" }, /unknown status/],
      [{ ...apRow, preferredDate: "02/10/2026" }, /preferredDate/],
      [{ ...apRow, fullName: "" }, /fullName/],
      [{ ...apRow, createdAt: "not-a-date" }, /createdAt/],
    ] as const) {
      const result = transformAppointment(row);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(reason);
    }
  });
});

describe("legacy queue import", () => {
  const row = {
    id: 3,
    queueNumber: 7,
    patientName: "Budi",
    poli: "Poli Umum",
    doctorName: "dr. Suriani",
    appointmentRequestId: 12,
    status: "done",
    queueDate: "2026-10-02",
    createdAt: "2026-10-02 01:00:00",
  };

  it("keeps the appointment link and encrypts the name when a key exists", () => {
    const saved = process.env.PII_ENCRYPTION_KEY;
    process.env.PII_ENCRYPTION_KEY = "k".repeat(40);
    _resetKeyCache();
    try {
      const result = transformQueueEntry(row);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.appointmentRequestId).toBe(12);
      expect(result.value.patientName).toMatch(/^v1:/);
    } finally {
      if (saved === undefined) delete process.env.PII_ENCRYPTION_KEY;
      else process.env.PII_ENCRYPTION_KEY = saved;
      _resetKeyCache();
    }
  });

  it("rejects a queue number of 0 or an unknown status", () => {
    expect(transformQueueEntry({ ...row, queueNumber: 0 }).ok).toBe(false);
    expect(transformQueueEntry({ ...row, status: "called" }).ok).toBe(false);
  });
});

describe("legacy user import", () => {
  it("maps roles and rejects unknown ones", () => {
    const ok = transformUser({
      id: 1,
      openId: "local-admin",
      role: "admin",
      createdAt: "2026-10-01 00:00:00",
    });
    expect(ok.ok && ok.value.role).toBe("admin");

    const bad = transformUser({ id: 2, openId: "x", role: "owner" });
    expect(bad.ok).toBe(false);
  });
});

describe("import accounting", () => {
  it("separates accepted rows from rejects", () => {
    const { values, rejected } = transformAll(
      [apRow, { ...apRow, id: 13, fullName: "" }],
      transformAppointment
    );
    expect(values).toHaveLength(1);
    expect(rejected).toEqual([{ id: 13, reason: "missing fullName" }]);
  });

  it("reports every count mismatch", () => {
    expect(
      compareCounts(
        { users: 2, appointment_requests: 5 },
        { users: 2, appointment_requests: 4 }
      )
    ).toEqual(["appointment_requests: expected 5 rows, found 4"]);
  });
});

afterAll(() => _resetKeyCache());
