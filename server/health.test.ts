import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./_core/app";
import { gitHead, headFromDotGit, stampBuildSha } from "./_core/buildStamp";
import { buildId, livezBody, runtimeName } from "./_core/health";

describe("runtimeName", () => {
  it("reports vercel when Vercel sets its marker", () => {
    expect(runtimeName({ VERCEL: "1" })).toBe("vercel");
  });

  it("defaults to vps", () => {
    expect(runtimeName({})).toBe("vps");
  });
});

describe("buildId", () => {
  it("prefers an explicit GIT_SHA", () => {
    expect(buildId({ GIT_SHA: " abc123 " })).toBe("abc123");
  });

  it("falls back to the Vercel commit env", () => {
    expect(buildId({ VERCEL_GIT_COMMIT_SHA: "def456" })).toBe("def456");
  });

  it("never returns an empty string", () => {
    expect(buildId({})).toBe("unknown");
    expect(buildId({ GIT_SHA: "   " })).toBe("unknown");
  });
});

describe("livezBody", () => {
  it("is pure — no database, no clock dependency", () => {
    const now = new Date("2026-12-05T01:02:03.000Z");
    expect(livezBody({}, now)).toEqual({
      ok: true,
      runtime: "vps",
      build: "unknown",
      timestamp: "2026-12-05T01:02:03.000Z",
    });
  });
});

describe("build stamping", () => {
  it("reads HEAD from the checkout", () => {
    expect(gitHead()).toMatch(/^[0-9a-f]{40}$/);
  });

  it("reads HEAD from .git/HEAD even when git refuses the directory", () => {
    expect(headFromDotGit()).toMatch(/^[0-9a-f]{40}$/);
    expect(headFromDotGit()).toBe(gitHead());
  });

  it("degrades to null outside a git checkout", () => {
    expect(gitHead("/tmp", 800)).toBeNull();
    expect(headFromDotGit("/tmp")).toBeNull();
  });

  it("fills GIT_SHA when the environment is silent", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(stampBuildSha(env)).toMatch(/^[0-9a-f]{40}$/);
    expect(env.GIT_SHA).toMatch(/^[0-9a-f]{40}$/);
  });

  it("never overrides a build identity that was already provided", () => {
    const env: NodeJS.ProcessEnv = { GIT_SHA: "already-set" };
    expect(stampBuildSha(env)).toBe("already-set");
    expect(env.GIT_SHA).toBe("already-set");
  });
});

describe("GET /livez", () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";

  beforeAll(async () => {
    server = createServer(createApp());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("answers without touching the database and is not cacheable", async () => {
    const response = await fetch(`${baseUrl}/livez`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.runtime).toBe(runtimeName());
    expect(body.build).toBe(buildId());
    expect(typeof body.timestamp).toBe("string");
  });
});
