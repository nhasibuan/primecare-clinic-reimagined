import { describe, expect, it } from "vitest";

import {
  CookieOnlyStateStore,
  RedisStateStore,
  type Auth0StateRecord,
} from "./auth0StateStore";

/** Minimal in-memory stand-in for the Redis commands the store uses. */
function fakeRedis(options: { dropGetDel?: boolean } = {}) {
  const data = new Map<string, { value: string; expiresAt: number }>();
  const calls: string[] = [];

  const get = async (key: string): Promise<string | null> => {
    calls.push("get");
    const hit = data.get(key);
    if (!hit) return null;
    if (hit.expiresAt < Date.now()) {
      data.delete(key);
      return null;
    }
    return hit.value;
  };

  const del = async (key: string): Promise<number> => {
    calls.push("del");
    return data.delete(key) ? 1 : 0;
  };

  const api: {
    set(key: string, value: string, mode: "EX", ttl: number): Promise<string>;
    get(key: string): Promise<string | null>;
    del(key: string): Promise<number>;
    getdel?: (key: string) => Promise<string | null>;
  } = {
    async set(key, value, _mode, ttl) {
      calls.push("set");
      data.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
      return "OK";
    },
    get,
    del,
  };

  if (!options.dropGetDel) {
    api.getdel = async (key: string) => {
      calls.push("getdel");
      const value = await get(key);
      data.delete(key);
      return value;
    };
  }

  return { api, data, calls };
}

const record: Auth0StateRecord = { verifier: "v".repeat(43), next: "/admin" };

describe("RedisStateStore", () => {
  it("stores with a TTL and consumes on read", async () => {
    const { api, calls } = fakeRedis();
    const store = new RedisStateStore(api, "auth0:state:");

    await store.put("state-1", record, 60_000);
    await expect(store.take("state-1")).resolves.toEqual(record);
    // Second read finds nothing: a replayed callback cannot redeem twice.
    await expect(store.take("state-1")).resolves.toBeNull();
    expect(calls).toContain("set");
    expect(calls.filter(c => c === "getdel")).toHaveLength(2);
  });

  it("falls back to GET+DEL where GETDEL is unavailable", async () => {
    const { api, calls } = fakeRedis({ dropGetDel: true });
    const store = new RedisStateStore(api, "auth0:state:");

    await store.put("state-2", record, 60_000);
    await expect(store.take("state-2")).resolves.toEqual(record);
    await expect(store.take("state-2")).resolves.toBeNull();
    expect(calls).toContain("del");
  });

  it("rejects a record it cannot trust", async () => {
    const { api } = fakeRedis();
    const store = new RedisStateStore(api, "auth0:state:");
    await api.set("auth0:state:bad", JSON.stringify({ verify: "typo" }), "EX", 60);
    await expect(store.take("bad")).resolves.toBeNull();
  });

  it("expires", async () => {
    let now = Date.now();
    const realNow = Date.now;
    Date.now = () => now;
    try {
      const { api } = fakeRedis();
      const store = new RedisStateStore(api, "auth0:state:");
      await store.put("state-3", record, 1_000);
      now += 5_000;
      await expect(store.take("state-3")).resolves.toBeNull();
    } finally {
      Date.now = realNow;
    }
  });
});

describe("CookieOnlyStateStore", () => {
  it("never invents a record", async () => {
    const store = new CookieOnlyStateStore();
    await store.put("state-1", record, 60_000);
    await expect(store.take("state-1")).resolves.toBeNull();
  });
});
