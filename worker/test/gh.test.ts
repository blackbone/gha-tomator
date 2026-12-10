import { describe, expect, it, vi } from "vitest";
import { authed as get } from "./authed";
import { cookieValue, mockGitHub, sessionCookie, setCookie, TOKEN } from "./helpers";

const ME = "GET https://api.github.com/user";

describe("GitHub errors", () => {
  it("401 clears the session cookie and returns 401", async () => {
    mockGitHub({ [ME]: () => Response.json({ message: "Bad credentials" }, { status: 401 }) });
    const res = await get("/api/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "unauthenticated" });
    expect(setCookie(res, "__Host-s")).toMatch(/Max-Age=0/);
    expect(cookieValue(setCookie(res, "__Host-s"))).toBe("");
  });

  it.each([403, 429])("%i with retry-after → 429 + Retry-After", async (status) => {
    mockGitHub({ [ME]: () => Response.json({ message: "slow down" }, { status, headers: { "retry-after": "42" } }) });
    const res = await get("/api/me");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(await res.json()).toMatchObject({ error: "rate limited" });
  });

  it("x-ratelimit-remaining: 0 + reset → 429 + seconds until reset", async () => {
    const reset = Math.floor(Date.now() / 1000) + 120;
    mockGitHub({ [ME]: () => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } }) });
    const res = await get("/api/me");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(119);
    expect(Number(res.headers.get("Retry-After"))).toBeLessThanOrEqual(120);
  });

  it("a reset already in the past → Retry-After: 1", async () => {
    const reset = Math.floor(Date.now() / 1000) - 10;
    mockGitHub({ [ME]: () => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } }) });
    const res = await get("/api/me");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("1");
  });

  it("403 without rate-limit headers stays 403", async () => {
    mockGitHub({ [ME]: () => Response.json({ message: "Resource not accessible by integration" }, { status: 403, headers: { "x-ratelimit-remaining": "4000" } }) });
    const res = await get("/api/me");
    expect(res.status).toBe(403);
    expect(res.headers.get("Retry-After")).toBeNull();
  });
});

describe("ETag passthrough", () => {
  const URL = "GET https://api.github.com/repos/octo/repo/branches?per_page=100";

  it("forwards If-None-Match and passes 304 back with the ETag", async () => {
    const calls = mockGitHub({ [URL]: () => new Response(null, { status: 304, headers: { etag: 'W/"abc"' } }) });
    const res = await get("/api/r/octo/repo/branches", { headers: { "If-None-Match": 'W/"abc"' } });
    expect(calls[0]!.headers.get("If-None-Match")).toBe('W/"abc"');
    expect(res.status).toBe(304);
    expect(res.headers.get("ETag")).toBe('W/"abc"');
  });

  it("returns the ETag with a 200", async () => {
    const calls = mockGitHub({ [URL]: () => Response.json([{ name: "main", commit: { sha: "s" }, protected: true }], { headers: { etag: '"v2"' } }) });
    const res = await get("/api/r/octo/repo/branches");
    expect(calls[0]!.headers.get("If-None-Match")).toBeNull();
    expect(res.headers.get("ETag")).toBe('"v2"');
    expect(await res.json()).toEqual([{ name: "main", sha: "s", protected: true }]);
  });
});

describe("logs", () => {
  it("never contain the Authorization token or the Cookie value", async () => {
    const logged: unknown[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logged.push(...a));
    // An unexpected (non-GhError) failure is the path that logs; a 401 and a GitHub error are exercised too.
    mockGitHub({
      [ME]: () => new Response("not json", { status: 200 }),
      "GET https://api.github.com/repos/octo/repo/branches?per_page=100": () => Response.json({ message: "Bad credentials" }, { status: 401 }),
      "GET https://api.github.com/repos/octo/repo/environments?per_page=100": () => Response.json({ message: "boom" }, { status: 500 }),
    });
    const cookie = await sessionCookie();
    const headers = { Cookie: cookie };
    expect((await get("/api/me", { headers })).status).toBe(500);
    await get("/api/r/octo/repo/branches", { headers });
    await get("/api/r/octo/repo/environments", { headers });
    expect(logged.length).toBeGreaterThan(0);
    const text = logged.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join("\n");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(cookie.slice(cookie.indexOf("=") + 1));
  });
});
