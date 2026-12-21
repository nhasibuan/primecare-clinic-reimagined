/**
 * Clinic domain router.
 *
 * Exposes public clinic content (profile + services) and admin operations
 * for updating clinic data, managing media assets, and saving service
 * listings.
 *
 * Per-user upload rate limiting is scoped to this module so it cannot be
 * accidentally shared with other domains.
 */

import { TRPCError } from "@trpc/server";
import { DB_UNAVAILABLE_ERR_MSG } from "@shared/const";
import {
  createMediaAsset,
  getAdminClinicContent,
  getAdminScheduleRows,
  getPublicClinicContent,
  saveClinicProfile,
  saveService,
} from "../repositories/clinicRepository";
import { getClientIp } from "../appointmentRequest";
import { recordAuditLog } from "../auditLog";
import { MediaPolicyError, assertMediaUploadAllowed } from "../mediaPolicy";
import { createRateLimiter } from "../rateLimiterFactory";
import { saveScheduleEntry } from "../services/scheduleService";
import { bumpPackVersion } from "../cagCache";
import {
  invalidatePublic,
  PUBLIC_CONTENT_KEY,
  PUBLIC_SCHEDULE_KEY,
} from "../publicContentCache";
import { isPrivateBucketConfigured, storagePut } from "../storage";
import { normalizeAssetFileName, decodeMediaUpload } from "../utils/mediaUtils";
import { adminProcedure, publicProcedure, router } from "../_core/trpc";
import {
  profileInput,
  scheduleEntryInput,
  serviceInput,
  uploadMediaInput,
} from "../schemas";

/**
 * Per-user upload rate limiter: max 20 uploads per 5-minute window.
 * Module-scoped to ensure isolation and testability; Redis-backed when
 * REDIS_URL is set (shared quota across instances).
 */
const uploadLimiter = createRateLimiter(
  {
    maxRequests: 20,
    windowMs: 5 * 60_000,
  },
  "clinic:uploadMedia"
);

export const clinicRouter = router({
  /**
   * Public: returns the clinic profile and published services.
   * Translates a DB-unavailable error into a tRPC SERVICE_UNAVAILABLE.
   */
  publicContent: publicProcedure.query(async () => {
    try {
      return await getPublicClinicContent();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("temporarily unavailable")
      ) {
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: DB_UNAVAILABLE_ERR_MSG,
        });
      }
      throw error;
    }
  }),

  /** Admin: returns the full clinic content including unpublished items. */
  adminContent: adminProcedure.query(() => getAdminClinicContent()),

  /** Admin: update the clinic profile fields. */
  updateProfile: adminProcedure
    .input(profileInput)
    .mutation(async ({ ctx, input }) => {
      await saveClinicProfile(input);
      invalidatePublic(PUBLIC_CONTENT_KEY);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "clinic.updateProfile",
        entityType: "clinic_profile",
        detail: "clinic profile updated",
        ipAddress: getClientIp(ctx.req),
      });
    }),

  /** Admin: create or update a service listing. */
  saveService: adminProcedure
    .input(serviceInput)
    .mutation(async ({ ctx, input }) => {
      await saveService(input);
      invalidatePublic(PUBLIC_CONTENT_KEY);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "clinic.saveService",
        entityType: "service",
        entityId: input.id ?? null,
        detail: `service "${input.name}" saved`,
        ipAddress: getClientIp(ctx.req),
      });
    }),

  /** Admin: opening-hours rows (including drafts) for the schedule editor. */
  scheduleRows: adminProcedure.query(() => getAdminScheduleRows()),

  /**
   * Admin: create or update an opening-hours row.
   *
   * The service must already exist in the CMS (services table); the doctor is
   * created on first use. The row is published immediately, so the public
   * schedule reflects the change on the next query — no redeploy.
   */
  saveSchedule: adminProcedure
    .input(scheduleEntryInput)
    .mutation(async ({ ctx, input }) => {
      const result = await saveScheduleEntry(input);
      // Invalidate the shared CAG cache: pack and answer keys embed this epoch,
      // so a schedule edit makes every pre-edit reply unreachable without a key
      // scan. (The deterministic engine still reads the static schedule map
      // today; the bump only costs one recompute, and becomes load-bearing once
      // the pack is built from the database.)
      void bumpPackVersion();
      invalidatePublic(PUBLIC_SCHEDULE_KEY);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "clinic.saveSchedule",
        entityType: "opening_schedule",
        entityId: result.id,
        detail: `${input.service} ${input.dayLabel} ${input.startTime}-${input.endTime}`,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),

  /**
   * Admin: upload a media asset (image or PDF).
   *
   * The client sends the file as a base64-encoded string to avoid
   * multipart form handling.  A separate body-size limit is set in
   * `server/_core/index.ts` for this specific tRPC path.
   *
   * Visibility follows the category (`server/mediaPolicy.ts`): documents are
   * refused unless a private bucket is configured, so patient scans can never
   * land in the public-read bucket.
   */
  uploadMedia: adminProcedure
    .input(uploadMediaInput)
    .mutation(async ({ ctx, input }) => {
      if (!(await uploadLimiter.attempt(String(ctx.user.id))).allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Terlalu banyak unggahan. Silakan coba lagi nanti.",
        });
      }

      let visibility: ReturnType<typeof assertMediaUploadAllowed>;
      try {
        visibility = assertMediaUploadAllowed(
          input.category,
          isPrivateBucketConfigured()
        );
      } catch (error) {
        if (error instanceof MediaPolicyError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: error.message,
          });
        }
        throw error;
      }

      const buffer = decodeMediaUpload(input);
      const fileName = normalizeAssetFileName(input.fileName);
      const stored = await storagePut(
        `clinic/${ctx.user.id}/${fileName}`,
        buffer,
        input.mimeType,
        visibility
      );

      const asset = await createMediaAsset({
        storageKey: stored.key,
        publicUrl: stored.url,
        fileName,
        altText: input.altText,
        mimeType: input.mimeType,
        category: input.category,
        uploadedBy: ctx.user.id,
      });

      await recordAuditLog({
        actorId: ctx.user.id,
        action: "clinic.uploadMedia",
        entityType: "media",
        entityId: asset.id,
        detail: `${input.category}/${fileName}`,
        ipAddress: getClientIp(ctx.req),
      });

      return asset;
    }),
});
