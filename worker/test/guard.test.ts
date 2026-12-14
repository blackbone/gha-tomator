import { describe, expect, it } from "vitest";
import type { Env } from "../env";
import { call, CSRF, mockGitHub, refuse, sessionCookie, setCookie } from "./helpers";

const dispatch = async (headers: Record<string, string>, bindings: Partial<Env> = {}) =>
  call("/api/r/octo/repo/dispatch", { method: "POST", headers: { Cookie: await sessionCookie(), ...headers }, body: "{}" }, bindings);

describe("CSRF on /api mutations", () => {
  it.each([
    ["no Origin", { "X-Requested-With": "gha-tomator", "Content-Type": "application/json" }],
    ["a foreign Origin", { ...CSRF, Origin: "https://evil.test", "Content-Type": "application/json" }],
    ["no X-Requested-With", { Origin: CSRF.Origin, "Content-Type": "application/json" }],
  ])("refuses a POST with %s", async (_, headers) => {
    expect((await dispatch(headers)).status).toBe(403);
  });

  it("requires a JSON body", async () => {
    expect((await dispatch({ ...CSRF, "Content-Type": "text/plain" })).status).toBe(415);
  });
});

describe("repo params", () => {
  it.each(["a%20b", "a%2Fb", "x".repeat(101)])("rejects owner %s", async (o) => {
    expect((await call(`/api/r/${o}/repo/branches`, { headers: { Cookie: await sessionCookie() } })).status).toBe(400);
  });

  it("rejects a bad repo name", async () => {
    expect((await call("/api/r/octo/a%20b/branches", { headers: { Cookie: await sessionCookie() } })).status).toBe(400);
  });

  it("lets valid names through", async () => {
    mockGitHub({ "GET https://api.github.com/repos/oc-to.x_1/re.po/branches?per_page=100": () => Response.json([]) });
    expect((await call("/api/r/oc-to.x_1/re.po/branches", { headers: { Cookie: await sessionCookie() } })).status).toBe(200);
  });
});

describe("session", () => {
  it("401 without a session", async () => {
    const res = await call("/api/me");
    expect(res.status).toBe(401);
    expect(setCookie(res, "__Host-s")).toBeUndefined();
  });

  // +10 s is inside the 30 s early-expiry margin, so it counts as expired too.
  it.each([-1, 10])("401 and clears a session expiring in %i s", async (dt) => {
    const res = await call("/api/me", { headers: { Cookie: await sessionCookie({ exp: Math.floor(Date.now() / 1000) + dt }) } });
    expect(res.status).toBe(401);
    expect(setCookie(res, "__Host-s")).toMatch(/Max-Age=0/);
  });
});

describe("rate limits", () => {
  it("429 with Retry-After when the per-user API limit refuses", async () => {
    const res = await call("/api/me", { headers: { Cookie: await sessionCookie() } }, { RL_API: refuse });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  });

  it("429 with Retry-After when the write limit refuses", async () => {
    const res = await dispatch({ ...CSRF, "Content-Type": "application/json" }, { RL_WRITE: refuse });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  });
});
