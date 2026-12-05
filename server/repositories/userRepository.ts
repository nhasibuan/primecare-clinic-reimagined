import { eq, desc, count, sql } from "drizzle-orm";
import { users, type InsertUser } from "../../drizzle/schema";
import { ENV } from "../_core/env";
import { MIN_ADMIN_COUNT_SAFE } from "@shared/const";
import { getDb, getDbOrFail, requireDb } from "../db";

export function resolveUserRole(
  incomingRole: InsertUser["role"],
  existingRole: "admin" | "user" | undefined,
  openId: string,
  ownerOpenId: string | undefined
): "admin" | "user" {
  return (
    incomingRole ?? existingRole ?? (openId === ownerOpenId ? "admin" : "user")
  );
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDbOrFail();

  const [existing] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.openId, user.openId))
    .limit(1);
  const role = resolveUserRole(
    user.role,
    existing?.role,
    user.openId,
    ENV.ownerOpenId
  );
  const values: InsertUser = {
    openId: user.openId,
    lastSignedIn: user.lastSignedIn ?? new Date(),
    role,
  };
  const updateSet: Record<string, unknown> = {
    lastSignedIn: values.lastSignedIn,
    role,
  };
  for (const field of ["name", "email", "loginMethod", "username"] as const) {
    if (user[field] !== undefined) {
      values[field] = user[field] ?? null;
      updateSet[field] = user[field] ?? null;
    }
  }
  await db
    .insert(users)
    .values(values)
    .onConflictDoUpdate({
      target: users.openId,
      set: updateSet as Partial<InsertUser>,
    });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDbOrFail();
  const result = await db
    .select()
    .from(users)
    .where(eq(users.openId, openId))
    .limit(1);
  return result[0] || null;
}

export type UserListItem = {
  id: number;
  openId: string;
  username: string | null;
  name: string | null;
  email: string | null;
  role: "admin" | "user";
  /** True when a local password is set (the hash itself never leaves the DB). */
  hasPassword: boolean;
  lastSignedIn: Date;
};

/** Shared column selection for user list queries — avoids repeating the column map. */
const USER_LIST_COLUMNS = {
  id: users.id,
  openId: users.openId,
  username: users.username,
  name: users.name,
  email: users.email,
  role: users.role,
  hasPassword: sql<boolean>`${users.passwordHash} is not null`,
  lastSignedIn: users.lastSignedIn,
} as const;

export async function listUsers(): Promise<UserListItem[]> {
  const db = requireDb(await getDb());
  return db
    .select(USER_LIST_COLUMNS)
    .from(users)
    .orderBy(desc(users.lastSignedIn));
}

export async function getUserById(id: number) {
  const db = requireDb(await getDb());
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return user || null;
}

export async function countAdmins(): Promise<number> {
  const db = requireDb(await getDb());
  const [result] = await db
    .select({ value: count() })
    .from(users)
    .where(eq(users.role, "admin"));
  return result?.value ?? 0;
}

/** Fetches a single user's list-safe fields by ID. Throws if not found. */
async function requireUserById(
  db: Awaited<ReturnType<typeof getDb>> & object,
  id: number
): Promise<UserListItem> {
  const [user] = await db
    .select(USER_LIST_COLUMNS)
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!user) throw new Error("Pengguna tidak ditemukan setelah diperbarui.");
  return user;
}

export async function promoteUser(targetUserId: number): Promise<UserListItem> {
  const db = requireDb(await getDb());
  const [user] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, targetUserId))
    .limit(1);
  if (!user) throw new Error("Pengguna tidak ditemukan.");
  if (user.role === "admin")
    throw new Error("Pengguna sudah menjadi administrator.");
  await db
    .update(users)
    .set({ role: "admin" })
    .where(eq(users.id, targetUserId));
  return requireUserById(db, targetUserId);
}

export async function demoteUser(targetUserId: number): Promise<UserListItem> {
  const db = requireDb(await getDb());
  const [user] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, targetUserId))
    .limit(1);
  if (!user) throw new Error("Pengguna tidak ditemukan.");
  if (user.role !== "admin") throw new Error("Pengguna bukan administrator.");
  const adminCount = await countAdmins();
  // Hard floor: never demote the final admin (guarantees recovery access).
  if (adminCount <= 1)
    throw new Error(
      "Tidak dapat menurunkan administrator terakhir. Tambahkan administrator lain terlebih dahulu."
    );
  // Soft floor: permit the demotion, but make the thin margin visible so the
  // remaining admins add a backup before an outage or another demotion.
  if (adminCount <= MIN_ADMIN_COUNT_SAFE) {
    console.warn(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "warn",
        component: "admin",
        message: `Admin count (${adminCount}) is at or below the safe minimum (${MIN_ADMIN_COUNT_SAFE}) after demotion request.`,
        targetUserId,
      })
    );
  }
  await db
    .update(users)
    .set({ role: "user" })
    .where(eq(users.id, targetUserId));
  return requireUserById(db, targetUserId);
}

// ── Local credentials ───────────────────────────────────────────────────────

/** Case-insensitive username lookup. Returns the full row (incl. hash). */
export async function getUserByUsername(username: string) {
  const db = requireDb(await getDb());
  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.username}) = ${username.trim().toLowerCase()}`)
    .limit(1);
  return user ?? null;
}

/**
 * Is this address already an admin in the users table?
 *
 * Used by the Auth0 allowlist so a colleague can be granted SSO by editing
 * their admin row instead of touching environment variables and restarting.
 * Only rows that are already admins count: the lookup can never promote
 * anyone, it only recognises an existing decision.
 */
export async function isAdminEmail(email: string): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  const db = requireDb(await getDb());
  const [row] = await db
    .select({ role: users.role })
    .from(users)
    .where(sql`lower(${users.email}) = ${normalized}`)
    .limit(1);
  return row?.role === "admin";
}

/** Updates lastSignedIn without touching role or credentials. */
export async function touchLastSignedIn(openId: string): Promise<void> {
  const db = requireDb(await getDb());
  await db
    .update(users)
    .set({ lastSignedIn: new Date() })
    .where(eq(users.openId, openId));
}

export async function createLocalUser(input: {
  username: string;
  name: string | null;
  passwordHash: string;
  role: "admin" | "user";
}): Promise<UserListItem> {
  const db = requireDb(await getDb());
  const [created] = await db
    .insert(users)
    .values({
      openId: `local:${input.username}`,
      username: input.username,
      name: input.name,
      passwordHash: input.passwordHash,
      loginMethod: "local",
      role: input.role,
    })
    .returning({ id: users.id });
  if (!created) throw new Error("Gagal membuat pengguna.");
  return requireUserById(db, created.id);
}

export async function updateLocalUser(
  id: number,
  patch: {
    username?: string;
    name?: string | null;
    passwordHash?: string;
    role?: "admin" | "user";
  }
): Promise<UserListItem> {
  const db = requireDb(await getDb());
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!existing) throw new Error("Pengguna tidak ditemukan.");

  await db
    .update(users)
    .set({
      ...(patch.username !== undefined ? { username: patch.username } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.passwordHash !== undefined
        ? { passwordHash: patch.passwordHash }
        : {}),
      ...(patch.role !== undefined ? { role: patch.role } : {}),
    })
    .where(eq(users.id, id));
  return requireUserById(db, id);
}

export async function deleteUserById(id: number): Promise<void> {
  const db = requireDb(await getDb());
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!existing) throw new Error("Pengguna tidak ditemukan.");
  await db.delete(users).where(eq(users.id, id));
}
