/**
 * In-process TTL cache for the two public homepage payloads
 * (`clinic.publicContent`, `schedule.getSchedule`).
 *
 * Why: every homepage visit used to run both queries against Neon, and each
 * isolated wake keeps the compute up for the scale-to-zero idle tail
 * (~5 minutes). At the 0.25 CU floor that added up to ~1.2 CU-hours/day of
 * the ~1.3 total burn (audit 2026-12-21), projecting quota exhaustion
 * around 29 Dec 2026. Both payloads are near-static (clinic profile,
 * published services, opening hours) and contain no patient data.
 *
 * Contract:
 * - Fresh entries are served without touching the database.
 * - Admin CMS mutations invalidate explicitly (see clinicRouter), so edits
 *   are visible immediately on the instance that served the mutation.
 * - On loader failure, a stale entry is served instead of the error, so the
 *   homepage keeps rendering while the database is unreachable (including
 *   a Neon compute suspension). With no entry at all, the error propagates
 *   unchanged, preserving the existing error mapping.
 * - Concurrent loads for one key share a single in-flight promise.
 * - The Vercel mirror caches per instance; cross-instance staleness there is
 *   bounded by the TTL.
 */

export const PUBLIC_CONTENT_TTL_MS = 60 * 60 * 1000;

export const PUBLIC_CONTENT_KEY = "clinic:publicContent";
export const PUBLIC_SCHEDULE_KEY = "schedule:publicSchedule";

type Entry = {
  value: unknown;
  expiresAt: number;
};

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();

export async function getOrLoadPublic<T>(
  key: string,
  loader: () => Promise<T>,
  ttlMs: number = PUBLIC_CONTENT_TTL_MS,
  now: () => number = Date.now
): Promise<T> {
  const hit = entries.get(key);
  if (hit && hit.expiresAt > now()) return hit.value as T;

  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;

  const load = (async () => {
    try {
      const value = await loader();
      entries.set(key, { value, expiresAt: now() + ttlMs });
      return value;
    } catch (error) {
      const stale = entries.get(key);
      if (stale) return stale.value as T;
      throw error;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, load);
  return load;
}

export function invalidatePublic(key: string): void {
  entries.delete(key);
}

/** Test hook: drop every entry and in-flight load. */
export function _resetPublicContentCache(): void {
  entries.clear();
  inflight.clear();
}
