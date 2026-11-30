import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetPiiReadCache,
  piiReadWindowKey,
  recordPiiRead,
} from "./auditLog";

describe("PII read audit", () => {
  beforeEach(() => _resetPiiReadCache());

  it("buckets reads per actor, entity type and 10-minute window", () => {
    const t0 = Date.UTC(2026, 10, 30, 4, 0, 0);
    const a = piiReadWindowKey(1, "appointment_request", t0);
    const b = piiReadWindowKey(1, "appointment_request", t0 + 9 * 60_000);
    const c = piiReadWindowKey(1, "appointment_request", t0 + 10 * 60_000);
    const otherActor = piiReadWindowKey(2, "appointment_request", t0);

    expect(a).toBe(b);
    expect(c).not.toBe(a);
    expect(otherActor).not.toBe(a);
  });

  it("records the first list read of a window and suppresses polling", async () => {
    const now = Date.UTC(2026, 10, 30, 4, 0, 0);
    const entry = {
      actorId: 7,
      entityType: "appointment_request",
      detail: "appointment list viewed (3 records)",
      ipAddress: "10.0.0.1",
    };

    await expect(recordPiiRead(entry, now)).resolves.toBe(true);
    await expect(recordPiiRead(entry, now + 30_000)).resolves.toBe(false);
    await expect(recordPiiRead(entry, now + 11 * 60_000)).resolves.toBe(true);
  });

  it("always records a single-record read, even inside one window", async () => {
    const now = Date.UTC(2026, 10, 30, 4, 0, 0);
    const entry = {
      actorId: 7,
      entityType: "appointment_request",
      entityId: 42,
      detail: "patient record opened",
      ipAddress: "10.0.0.1",
    };
    await expect(recordPiiRead(entry, now)).resolves.toBe(true);
    await expect(recordPiiRead(entry, now + 1_000)).resolves.toBe(true);
  });
});
