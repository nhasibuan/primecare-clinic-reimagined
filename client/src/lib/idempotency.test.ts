import { describe, expect, it } from "vitest";

import { newIdempotencyKey } from "./idempotency";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newIdempotencyKey", () => {
  it("uses crypto.randomUUID when the browser provides it", () => {
    const key = newIdempotencyKey({ randomUUID: () => "11111111-2222-4333-8444-555555555555" });
    expect(key).toBe("11111111-2222-4333-8444-555555555555");
  });

  it("builds a valid v4 UUID when randomUUID is missing", () => {
    const key = newIdempotencyKey({
      getRandomValues: array => {
        for (let i = 0; i < array.length; i += 1) array[i] = (i * 17) % 256;
        return array;
      },
    });
    expect(key).toMatch(UUID_V4);
  });

  it("still returns a well-formed key with no crypto at all", () => {
    expect(newIdempotencyKey({})).toMatch(UUID_V4);
  });

  it("produces a different key per attempt", () => {
    const first = newIdempotencyKey({});
    const second = newIdempotencyKey({});
    expect(first).not.toBe(second);
  });
});
