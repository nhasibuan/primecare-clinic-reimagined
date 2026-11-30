import { describe, expect, it } from "vitest";
import { sessionTokenCandidates } from "./sessionCandidates";

describe("sessionTokenCandidates", () => {
  it("prefers the __Host- cookie over the legacy plain cookie", () => {
    expect(
      sessionTokenCandidates({ hostCookie: "host", plainCookie: "plain" })
    ).toEqual(["host", "plain"]);
  });

  it("includes the plain cookie so a stale one can be skipped by verification", () => {
    expect(sessionTokenCandidates({ plainCookie: "plain" })).toEqual(["plain"]);
  });

  it("uses the Bearer header only when no cookie was sent", () => {
    expect(
      sessionTokenCandidates({ authorization: "Bearer token" })
    ).toEqual(["token"]);
    expect(
      sessionTokenCandidates({
        hostCookie: "host",
        authorization: "Bearer token",
      })
    ).toEqual(["host"]);
  });

  it("returns no candidates when nothing was sent", () => {
    expect(sessionTokenCandidates({})).toEqual([]);
    expect(sessionTokenCandidates({ authorization: "Basic abc" })).toEqual([]);
  });
});
