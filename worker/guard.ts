import { createMiddleware } from "hono/factory";
import type { HonoEnv, Session } from "./env";
import { clearCookie, getSealed } from "./session";

/** Mutations: same Origin + custom header + JSON body (forces CORS preflight cross-origin). */
export const csrf = createMiddleware<HonoEnv>(async (c, next) => {
  const origin = c.req.header("origin");
  if (origin !== new URL(c.req.url).origin || c.req.header("x-requested-with") !== "gha-tomator") return c.json({ error: "csrf" }, 403);
  if (c.req.method !== "POST" || c.req.path.startsWith("/auth/")) return next();
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "json required" }, 415);
  return next();
});

export const session = createMiddleware<HonoEnv>(async (c, next) => {
  const s = await getSealed<Session>(c, "s");
  if (!s || s.exp * 1000 < Date.now() + 30_000) {
    if (s) clearCookie(c, "s");
    return c.json({ error: "unauthenticated" }, 401);
  }
  c.set("session", s);
  const rl = await c.env.RL_API?.limit({ key: String(s.uid) });
  if (rl && !rl.success) return c.json({ error: "rate limited" }, 429, { "Retry-After": "60" });
  await next();
});

export const writeLimit = createMiddleware<HonoEnv>(async (c, next) => {
  const rl = await c.env.RL_WRITE?.limit({ key: String(c.get("session").uid) });
  if (rl && !rl.success) return c.json({ error: "rate limited" }, 429, { "Retry-After": "60" });
  await next();
});

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
export const repoParams = createMiddleware<HonoEnv>(async (c, next) => {
  const { o, r } = c.req.param() as { o?: string; r?: string };
  if (!o || !r || !NAME.test(o) || !NAME.test(r)) return c.json({ error: "bad repo" }, 400);
  await next();
});
