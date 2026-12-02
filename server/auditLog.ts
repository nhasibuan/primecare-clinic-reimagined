import { getDb } from "./db";
import { auditLogs } from "../drizzle/schema";

export type AuditAction =
  | "auth.login"
  | "auth.logout"
  | "user.promote"
  | "user.demote"
  | "user.create"
  | "user.update"
  | "user.delete"
  | "captcha.toggle"
  | "clinic.updateProfile"
  | "clinic.saveService"
  | "clinic.saveSchedule"
  | "clinic.uploadMedia"
  | "appointment.updateStatus"
  | "appointment.updatePatientData"
  | "patient.read"
  | "patient.export"
  | "queue.add"
  | "queue.callNext"
  | "queue.complete"
  | "queue.skip"
  | "queue.reset"
  | "queue.updateSettings"
  | "signature.update";

export type AuditEntry = {
  actorId: number | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | number | null;
  detail?: string | null;
  ipAddress?: string | null;
};

/**
 * Records an admin action in the audit log.
 * Best-effort: failures are logged but never block the primary operation.
 * The `detail` field is truncated to 2 000 characters to avoid oversized rows.
 */
export async function recordAuditLog(entry: AuditEntry): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.insert(auditLogs).values({
      actorId: entry.actorId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId != null ? String(entry.entityId) : null,
      detail: entry.detail ? entry.detail.slice(0, 2000) : null,
      ipAddress: entry.ipAddress ?? null,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "error",
        component: "audit",
        message: "Failed to record audit log",
        action: entry.action,
        error: error instanceof Error ? error.message : "Unknown",
      })
    );
  }
}

/**
 * PII read log (UU PDP No. 27/2022 accountability).
 *
 * Admin list screens poll; writing one audit row per poll would bury the
 * signal in noise. Reads are therefore collapsed per (actor, entity type,
 * 10-minute window) — the first read of a window is recorded, later polls in
 * the same window are not. Single-record reads (entityId set) are always
 * recorded: those are deliberate, attributable accesses.
 */
const PII_READ_WINDOW_MS = 10 * 60_000;
const _piiReadSeen = new Map<string, number>();

export function piiReadWindowKey(
  actorId: number | null,
  entityType: string,
  atMs: number
): string {
  const window = Math.floor(atMs / PII_READ_WINDOW_MS);
  return `${actorId ?? "anon"}:${entityType}:${window}`;
}

export function _resetPiiReadCache(): void {
  _piiReadSeen.clear();
}

export async function recordPiiRead(
  entry: Omit<AuditEntry, "action">,
  nowMs: number = Date.now()
): Promise<boolean> {
  const isSingleRecord = entry.entityId != null;
  const windowKey = piiReadWindowKey(entry.actorId, entry.entityType, nowMs);

  if (!isSingleRecord) {
    const last = _piiReadSeen.get(windowKey);
    if (last !== undefined && nowMs - last < PII_READ_WINDOW_MS) return false;
  }
  _piiReadSeen.set(windowKey, nowMs);
  if (_piiReadSeen.size > 2000) _piiReadSeen.clear();

  await recordAuditLog({ ...entry, action: "patient.read" });
  return true;
}
