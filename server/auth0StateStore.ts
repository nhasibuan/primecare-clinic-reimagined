/**
 * Where a started Auth0 login waits while the user is at the tenant.
 *
 * The first version kept everything in a host-only cookie, which is correct
 * but brittle: the browser drops it for a dozen ordinary reasons (a different
 * tab, an expired window, a link opened from chat, a private window), and the
 * person sees "sesi login tidak cocok" for what is really "your cookie is
 * gone". In production this was the failure we hit repeatedly — eight
 * rejections in one afternoon while the SSO itself worked.
 *
 * So the state now has a server-side home as well:
 *
 *   - **Redis (primary deployment)** — the record lives next to the session
 *     data, survives navigation, and is deleted the moment it is used. The
 *     state string is 128 bits of randomness, single-use and short-lived, which
 *     is what actually stops CSRF; the cookie is a second lock, not the lock.
 *   - **Cookie only (no Redis, e.g. the Vercel mirror)** — unchanged behaviour,
 *     because a serverless function has no shared memory to put it in.
 *
 * `take()` deletes on read, so a replayed callback cannot be redeemed twice.
 */

import { ENV } from "./_core/env";

export const AUTH0_STATE_PREFIX = "auth0:state:";

export type Auth0StateRecord = { verifier: string; next: string };

export interface Auth0StateStore {
  put(state: string, record: Auth0StateRecord, ttlMs: number): Promise<void>;
  /** Reads and consumes the record. Returns null when absent or expired. */
  take(state: string): Promise<Auth0StateRecord | null>;
}

/** No-op store: the cookie is the only carrier (serverless). */
export class CookieOnlyStateStore implements Auth0StateStore {
  async put(_state: string, _record: Auth0StateRecord, _ttlMs: number): Promise<void> {
    /* the cookie already carries it */
  }
  async take(_state: string): Promise<Auth0StateRecord | null> {
    return null;
  }
}

type RedisGetDel = {
  set(key: string, value: string, mode: "EX", ttlSeconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  getdel?: (key: string) => Promise<string | null>;
  del?: (key: string) => Promise<number>;
};

export class RedisStateStore implements Auth0StateStore {
  private readonly client: RedisGetDel;
  private readonly prefix: string;

  constructor(client: RedisGetDel, prefix: string = AUTH0_STATE_PREFIX) {
    this.client = client;
    this.prefix = prefix;
  }

  async put(state: string, record: Auth0StateRecord, ttlMs: number): Promise<void> {
    const seconds = Math.max(1, Math.ceil(ttlMs / 1000));
    await this.client.set(this.prefix + state, JSON.stringify(record), "EX", seconds);
  }

  async take(state: string): Promise<Auth0StateRecord | null> {
    const key = this.prefix + state;
    let raw: string | null;
    if (typeof this.client.getdel === "function") {
      raw = await this.client.getdel(key);
    } else {
      // Redis < 6.2: read then delete. Two commands, and a crash between them
      // leaves the key to expire rather than letting it be reused.
      raw = await this.client.get(key);
      if (raw && typeof this.client.del === "function") {
        await this.client.del(key);
      }
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<Auth0StateRecord>;
      if (typeof parsed.verifier !== "string" || typeof parsed.next !== "string") {
        return null;
      }
      return { verifier: parsed.verifier, next: parsed.next };
    } catch {
      return null;
    }
  }
}

/**
 * One store per process. Starts as the cookie-only store and upgrades to Redis
 * once the client connects — the same shape as the rate limiter factory, and
 * for the same reason: `ioredis` is an ESM-only import and the composition
 * root must stay synchronous.
 *
 * Redis being unavailable never disables sign-in: the cookie keeps working on
 * its own, which is exactly the pre-existing behaviour.
 */
let cached: Auth0StateStore = new CookieOnlyStateStore();
let ready: Promise<void> | null = null;

/**
 * Resolves to the best store available right now.
 *
 * Awaited (bounded) rather than fired and forgotten: the first login after a
 * restart must not write its state to the cookie-only store while the Redis
 * client is still connecting, or that one login silently loses the fallback.
 */
export async function getAuth0StateStore(): Promise<Auth0StateStore> {
  if (!ready) ready = upgradeToRedis();
  await Promise.race([ready, new Promise<void>(resolve => setTimeout(resolve, 300))]);
  return cached;
}

async function upgradeToRedis(): Promise<void> {
  if (!ENV.redisUrl) return;
  try {
    const [{ default: Redis }] = await Promise.all([import("ioredis")]);
    const client = new Redis(ENV.redisUrl, {
      maxRetriesPerRequest: 1,
      commandTimeout: 500,
    });
    client.on("error", () => {});
    cached = new RedisStateStore(client as unknown as RedisGetDel);
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "info",
        component: "auth0",
        message: "OAuth state store enabled via Redis.",
      })
    );
  } catch (error) {
    console.warn(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "warn",
        component: "auth0",
        message: "OAuth state store kept on the cookie (Redis unavailable).",
        error: error instanceof Error ? error.message : "Unknown",
      })
    );
  }
}

/** Test hook: forget the cached store. */
export function _resetAuth0StateStore(): void {
  cached = new CookieOnlyStateStore();
  ready = null;
}
