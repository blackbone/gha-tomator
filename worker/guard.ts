import { createMiddleware } from "hono/factory";
import type { HonoEnv, Session } from "./env";
import { clearCookie, getSealed, unseal } from "./session";

export const ACCESS_AAD = "mat";

/** Mutations: same Origin + custom header + JSON body (forces CORS preflight cross-origin). */
export const csrf = createMiddleware<HonoEnv>(async (c, next) => {
  // A bearer token is never attached by a browser on its own: no CSRF surface (agents, /mcp).
  if (bearer(c.req.header("authorization"))) return next();
  const origin = c.req.header("origin");
  if (origin !== new URL(c.req.url).origin || c.req.header("x-requested-with") !== "gha-tomator") return c.json({ error: "csrf" }, 403);
  if (c.req.method !== "POST" || c.req.path.startsWith("/auth/")) return next();
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "json required" }, 415);
  return next();
});

const bearer = (h?: string) => /^Bearer\s+(\S+)$/i.exec(h ?? "")?.[1];

/** Cookie session (browser) or `Authorization: Bearer <MCP access token>` (agents); both hold a `Session`. */
export const session = createMiddleware<HonoEnv>(async (c, next) => {
  const b = bearer(c.req.header("authorization"));
  const s = b ? await unseal<Session>(c.env, b, ACCESS_AAD) : await getSealed<Session>(c, "s");
  if (!s || s.exp * 1000 < Date.now() + 30_000) {
    if (s && !b) clearCookie(c, "s");
    return c.json({ error: "unauthenticated" }, 401);
  }
  c.set("session", s);
  const rl = await c.env.RL_API?.limit({ key: String(s.uid) });
  if (rl && !rl.success) return c.json({ error: "rate limited" }, 429, { "Retry-After": "60" });
  await next();
});

/** Sign-in and agent registration routes: per-IP limit (RL_AUTH). */
export const authLimit = createMiddleware<HonoEnv>(async (c, next) => {
  const ok = await c.env.RL_AUTH?.limit({ key: c.req.header("cf-connecting-ip") ?? "local" });
  if (ok && !ok.success) return c.text("Too many requests", 429, { "Retry-After": "60" });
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
