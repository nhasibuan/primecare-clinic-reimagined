/**
 * Admin domain router.
 *
 * Handles user management (list, create, edit, delete, role changes) and
 * site-wide administrative settings such as the CAPTCHA toggle. All procedures
 * require the admin role — enforced by `adminProcedure`.
 *
 * Credential rules:
 *   - Password hashes never leave the server; list responses only say whether
 *     a password is set (`hasPassword`).
 *   - The environment bootstrap account (`ADMIN_USERNAME` +
 *     `ADMIN_PASSWORD_HASH`) is managed on the server, not in this panel, so its
 *     credential fields are immutable here.
 *   - The last admin cannot be demoted or deleted, and nobody can demote or
 *     delete themselves.
 */

import { TRPCError } from "@trpc/server";
import {
  countAdmins,
  createLocalUser,
  deleteUserById,
  demoteUser,
  getUserById,
  listUsers,
  promoteUser,
  updateLocalUser,
} from "../repositories/userRepository";
import { toggleCaptchaEnabled } from "../repositories/clinicRepository";
import { getClientIp } from "../appointmentRequest";
import { recordAuditLog } from "../auditLog";
import { hashPassword, LOCAL_ADMIN_OPEN_ID } from "../localAuth";
import { ENV } from "../_core/env";
import { adminProcedure, router } from "../_core/trpc";
import {
  createUserInput,
  toggleCaptchaInput,
  updateUserInput,
  userIdInput,
} from "../schemas";

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: string }).code;
  if (code === "23505") return true;
  return (
    error instanceof Error && error.message.includes("duplicate key value")
  );
}

function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: string }).code;
  return code === "23503";
}

export const adminRouter = router({
  /** Returns all registered users ordered by last sign-in. */
  listUsers: adminProcedure.query(() => listUsers()),

  /**
   * Creates a local user that can sign in at /login with username + password.
   * OAuth users are created elsewhere; this endpoint only owns local accounts.
   */
  createUser: adminProcedure
    .input(createUserInput)
    .mutation(async ({ ctx, input }) => {
      if (
        ENV.adminUsername &&
        input.username.toLowerCase() === ENV.adminUsername.toLowerCase()
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Username "${input.username}" dipakai akun bootstrap (ADMIN_USERNAME).`,
        });
      }

      const passwordHash = await hashPassword(input.password);
      let user;
      try {
        user = await createLocalUser({
          username: input.username,
          name: input.name ?? null,
          passwordHash,
          role: input.role,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Username "${input.username}" sudah dipakai.`,
          });
        }
        throw error;
      }

      await recordAuditLog({
        actorId: ctx.user.id,
        action: "user.create",
        entityType: "user",
        entityId: user.id,
        detail: `local user ${input.username} (${input.role})`,
        ipAddress: getClientIp(ctx.req),
      });
      return user;
    }),

  /**
   * Updates username, display name, password and/or role.
   * A blank password keeps the current one; a non-empty password is re-hashed.
   */
  updateUser: adminProcedure
    .input(updateUserInput)
    .mutation(async ({ ctx, input }) => {
      const target = await getUserById(input.userId);
      if (!target) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Pengguna tidak ditemukan.",
        });
      }

      const isBootstrap = target.openId === LOCAL_ADMIN_OPEN_ID;
      if (
        isBootstrap &&
        (input.username !== undefined ||
          input.password !== undefined ||
          (input.role !== undefined && input.role !== "admin"))
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Akun bootstrap dikelola lewat ADMIN_USERNAME/ADMIN_PASSWORD_HASH di server, bukan dari panel ini.",
        });
      }

      if (
        input.username !== undefined &&
        target.openId !== LOCAL_ADMIN_OPEN_ID &&
        ENV.adminUsername &&
        input.username.toLowerCase() === ENV.adminUsername.toLowerCase()
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Username "${input.username}" dipakai akun bootstrap (ADMIN_USERNAME).`,
        });
      }

      if (input.userId === ctx.user.id && input.role === "user") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Anda tidak dapat menurunkan diri sendiri. Minta administrator lain yang melakukannya.",
        });
      }

      if (
        target.role === "admin" &&
        input.role === "user" &&
        (await countAdmins()) <= 1
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Tidak dapat menurunkan administrator terakhir. Tambahkan administrator lain terlebih dahulu.",
        });
      }

      let user;
      try {
        user = await updateLocalUser(input.userId, {
          ...(input.username !== undefined ? { username: input.username } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.password
            ? { passwordHash: await hashPassword(input.password) }
            : {}),
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Username "${input.username}" sudah dipakai.`,
          });
        }
        throw error;
      }

      const changed = [
        input.username !== undefined ? "username" : null,
        input.name !== undefined ? "name" : null,
        input.role !== undefined ? "role" : null,
        input.password ? "password" : null,
      ].filter(Boolean);

      await recordAuditLog({
        actorId: ctx.user.id,
        action: "user.update",
        entityType: "user",
        entityId: input.userId,
        // Field names only — never the password or its hash.
        detail: changed.join(", ") || "no fields",
        ipAddress: getClientIp(ctx.req),
      });
      return user;
    }),

  /** Deletes a local user. Refuses self, the bootstrap account, and the last admin. */
  deleteUser: adminProcedure
    .input(userIdInput)
    .mutation(async ({ ctx, input }) => {
      const target = await getUserById(input.userId);
      if (!target) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Pengguna tidak ditemukan.",
        });
      }
      if (target.openId === LOCAL_ADMIN_OPEN_ID) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Akun bootstrap tidak dapat dihapus; ubah kredensialnya lewat environment server.",
        });
      }
      if (target.id === ctx.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Anda tidak dapat menghapus akun yang sedang dipakai.",
        });
      }
      if (target.role === "admin" && (await countAdmins()) <= 1) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Tidak dapat menghapus administrator terakhir. Tambahkan administrator lain terlebih dahulu.",
        });
      }

      try {
        await deleteUserById(input.userId);
      } catch (error) {
        if (isForeignKeyViolation(error)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Pengguna memiliki data terkait (media atau aktivitas). Turunkan perannya saja, atau pindahkan datanya lebih dulu.",
          });
        }
        throw error;
      }

      await recordAuditLog({
        actorId: ctx.user.id,
        action: "user.delete",
        entityType: "user",
        entityId: input.userId,
        detail: `deleted ${target.username ?? target.openId}`,
        ipAddress: getClientIp(ctx.req),
      });
      return { success: true } as const;
    }),

  /**
   * Enables or disables the Turnstile CAPTCHA on the public appointment form.
   * Uses the repository layer — no raw ORM access in the router.
   */
  toggleCaptcha: adminProcedure
    .input(toggleCaptchaInput)
    .mutation(async ({ ctx, input }) => {
      const result = await toggleCaptchaEnabled(input.enabled).catch(err => {
        if (err instanceof Error && err.message.includes("tidak ditemukan")) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Profil klinik tidak ditemukan.",
          });
        }
        throw err;
      });

      await recordAuditLog({
        actorId: ctx.user.id,
        action: "captcha.toggle",
        entityType: "clinic",
        entityId: result.profileId,
        detail: `captcha → ${input.enabled}`,
        ipAddress: getClientIp(ctx.req),
      });

      return { enabled: result.enabled };
    }),

  /**
   * Promotes a regular user to the admin role.
   * Self-promotion is blocked at the router level as an explicit guard.
   */
  promoteUser: adminProcedure
    .input(userIdInput)
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Anda tidak dapat menaikkan diri sendiri.",
        });
      }
      const result = await promoteUser(input.userId);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "user.promote",
        entityType: "user",
        entityId: input.userId,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),

  /**
   * Demotes an admin to a regular user role.
   * Self-demotion is blocked to prevent accidental lockout.
   */
  demoteUser: adminProcedure
    .input(userIdInput)
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Anda tidak dapat menurunkan diri sendiri. Minta administrator lain yang melakukannya.",
        });
      }
      const result = await demoteUser(input.userId);
      await recordAuditLog({
        actorId: ctx.user.id,
        action: "user.demote",
        entityType: "user",
        entityId: input.userId,
        ipAddress: getClientIp(ctx.req),
      });
      return result;
    }),
});
