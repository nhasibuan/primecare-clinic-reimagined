import { describe, expect, it } from "vitest";
import {
  MediaPolicyError,
  assertMediaUploadAllowed,
  isPrivateMediaCategory,
  mediaVisibilityFor,
} from "./mediaPolicy";

describe("media visibility policy", () => {
  it("treats documents as private and imagery as public", () => {
    expect(isPrivateMediaCategory("document")).toBe(true);
    expect(mediaVisibilityFor("document")).toBe("private");
    for (const category of ["brand", "service", "clinician", "facility"]) {
      expect(mediaVisibilityFor(category)).toBe("public");
    }
  });

  it("rejects document uploads when no private bucket is configured", () => {
    expect(() => assertMediaUploadAllowed("document", false)).toThrow(
      MediaPolicyError
    );
    expect(() => assertMediaUploadAllowed("document", false)).toThrow(
      /S3_BUCKET_PRIVATE/
    );
  });

  it("allows document uploads once a private bucket exists", () => {
    expect(assertMediaUploadAllowed("document", true)).toBe("private");
  });

  it("never blocks public categories, even without a private bucket", () => {
    expect(assertMediaUploadAllowed("service", false)).toBe("public");
    expect(assertMediaUploadAllowed("brand", false)).toBe("public");
  });
});
