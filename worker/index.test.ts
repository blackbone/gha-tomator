import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index";
import { seal } from "./session";
import type { Env } from "./env";

const env = {
  SESSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))),
  ASSETS: { fetch: vi.fn(async () => new Response("<!doctype html>", { status: 200 })) },
} as unknown as Env;

const get = async (path: string) => {
  const s = await seal(env, { tok: "t", exp: Date.now() / 1000 + 3600, uid: 1, login: "u" }, "s");
  return app.request(path, { headers: { cookie: `s=${s}` } }, env);
};

describe("unknown paths", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["/api/nope", "/api/r/o/repo/nope"])("%s returns JSON 404, not the SPA", async (path) => {
    const res = await get(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found" });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it("non-API paths still go to the SPA assets", async () => {
    const res = await get("/o/r/actions");
    expect(res.status).toBe(200);
    expect(env.ASSETS.fetch).toHaveBeenCalledOnce();
  });
});
