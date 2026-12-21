import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetPublicContentCache,
  getOrLoadPublic,
  invalidatePublic,
} from "./publicContentCache";

describe("getOrLoadPublic", () => {
  beforeEach(() => _resetPublicContentCache());

  it("serves fresh entries without reloading", async () => {
    const loader = vi.fn(async () => ({ n: 1 }));
    const first = await getOrLoadPublic("k", loader, 1000, () => 0);
    const second = await getOrLoadPublic("k", loader, 1000, () => 999);
    expect(first).toEqual({ n: 1 });
    expect(second).toEqual({ n: 1 });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("reloads after the TTL expires", async () => {
    let n = 0;
    const loader = vi.fn(async () => ({ n: ++n }));
    await getOrLoadPublic("k", loader, 1000, () => 0);
    const after = await getOrLoadPublic("k", loader, 1000, () => 1001);
    expect(after).toEqual({ n: 2 });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("serves stale on loader failure, propagates with no entry", async () => {
    const ok = vi.fn(async () => ({ n: 1 }));
    await getOrLoadPublic("k", ok, 1000, () => 0);
    const failing = vi.fn(async () => {
      throw new Error("Database is temporarily unavailable.");
    });
    const stale = await getOrLoadPublic("k", failing, 1000, () => 5000);
    expect(stale).toEqual({ n: 1 });

    _resetPublicContentCache();
    await expect(
      getOrLoadPublic("k", failing, 1000, () => 0)
    ).rejects.toThrow("temporarily unavailable");
  });

  it("invalidation forces a reload", async () => {
    let n = 0;
    const loader = vi.fn(async () => ({ n: ++n }));
    await getOrLoadPublic("k", loader, 60_000, () => 0);
    invalidatePublic("k");
    const after = await getOrLoadPublic("k", loader, 60_000, () => 1);
    expect(after).toEqual({ n: 2 });
  });

  it("shares one in-flight load across concurrent callers", async () => {
    let release!: (v: { n: number }) => void;
    const loader = vi.fn(
      () => new Promise<{ n: number }>(resolve => (release = resolve))
    );
    const a = getOrLoadPublic("k", loader, 1000, () => 0);
    const b = getOrLoadPublic("k", loader, 1000, () => 0);
    release({ n: 7 });
    await expect(a).resolves.toEqual({ n: 7 });
    await expect(b).resolves.toEqual({ n: 7 });
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
