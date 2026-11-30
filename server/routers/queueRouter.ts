/**
 * Queue domain router.
 *
 * Provides a public read endpoint for the On-Screen Display (OSD) and
 * admin operations for managing the patient queue and display settings.
 */

import {
  addQueueEntry,
  callQueueEntry,
  completeQueueEntry,
  getActiveQueueNumber,
  getOsdSettings,
  getPublicQueueEntries,
  getQueueEntries,
  resetQueue,
  skipQueueEntry,
  updateOsdSettings,
} from "../repositories/queueRepository";
import { getClientIp } from "../appointmentRequest";
import { getTodayDateString } from "../utils/queueUtils";
import { recordAuditLog, recordPiiRead } from "../auditLog";
import { adminProcedure, publicProcedure, router } from "../_core/trpc";
import {
  addQueueEntryInput,
  queueEntryIdInput,
  updateOsdSettingsInput,
} from "../schemas";

export const queueRouter = router({
  /**
   * Public: snapshot of the current queue for the waiting-room OSD display.
   * Returns entries, the active queue number and display settings.
   */
  display: publicProcedure.query(async () => {
    const [entries, activeNumber, settings] = await Promise.all([
      getPublicQueueEntries(),
      getActiveQueueNumber(),
      getOsdSettings(),
    ]);
    return { entries, activeNumber, settings };
  }),

  /** Admin: list all queue entries for today (decrypted names → audited read). */
  list: adminProcedure.query(async ({ ctx }) => {
    const rows = await getQueueEntries();
    await recordPiiRead({
      actorId: ctx.user.id,
      entityType: "queue_entry",
      detail: `queue list viewed (${rows.length} records)`,
      ipAddress: getClientIp(ctx.req),
    });
    return rows;
  }),

  /** Admin: retrieve OSD display settings. */
  settings: adminProcedure.query(() => getOsdSettings()),

  /** Admin: add a new patient to the queue. */
  add: adminProcedure
    .input(addQueueEntryInput)
    .mutation(async ({ ctx, input }) => {
      const result = await addQueueEntry(input);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "queue.add",
        entityType: "queue",
        entityId: result.queueNumber,
        // Never write the patient name here: audit_logs.detail is an
        // unencrypted column, so a plain-text name would bypass the PII
        // encryption that queue_entries.patientName gets.
        detail: `queue #${result.queueNumber} → ${input.poli}`,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),

  /** Admin: call a patient to the consultation room. */
  callNext: adminProcedure
    .input(queueEntryIdInput)
    .mutation(async ({ ctx, input }) => {
      const result = await callQueueEntry(input.id);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "queue.callNext",
        entityType: "queue",
        entityId: input.id,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),

  /** Admin: mark a patient's consultation as completed. */
  complete: adminProcedure
    .input(queueEntryIdInput)
    .mutation(async ({ ctx, input }) => {
      const result = await completeQueueEntry(input.id);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "queue.complete",
        entityType: "queue",
        entityId: input.id,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),

  /** Admin: mark a patient's queue entry as skipped. */
  skip: adminProcedure
    .input(queueEntryIdInput)
    .mutation(async ({ ctx, input }) => {
      const result = await skipQueueEntry(input.id);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "queue.skip",
        entityType: "queue",
        entityId: input.id,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),

  /** Admin: reset (delete) all queue entries for today. */
  reset: adminProcedure.mutation(async ({ ctx }) => {
    const result = await resetQueue();
    await recordAuditLog({
      actorId: ctx.user.id,
      action: "queue.reset",
      entityType: "queue",
      detail: `reset ${result.deletedCount} entri antrean untuk ${getTodayDateString()}`,
      ipAddress: getClientIp(ctx.req),
    });
    return result;
  }),

  /** Admin: update the OSD running text and/or YouTube embed URL. */
  updateSettings: adminProcedure
    .input(updateOsdSettingsInput)
    .mutation(async ({ ctx, input }) => {
      const result = await updateOsdSettings(input);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "queue.updateSettings",
        entityType: "osd",
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),
});
