import { Hono } from "hono";
import type { HonoEnv, Session } from "./env";
import { clearCookie, getSealed, setSealed } from "./session";
import { csrf } from "./guard";
import { safeBack, signInErrorUrl, type SignInError } from "../shared/auth";

const rand = (n = 32) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function s256(v: string) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  return btoa(String.fromCharCode(...h)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const redirectUri = (url: string) => new URL("/auth/callback", url).toString();

/** Classifies the callback query before any network call; null = state is ours, go exchange `code`. */
export function callbackCheck(q: { code?: string; state?: string; error?: string }, saved: { state: string } | null): SignInError | "restart" | null {
  if (q.error) return q.error === "access_denied" ? "denied" : "exchange";
  // Installation flow without a prior /auth/login (setup_action=install) has no state: start a fresh sign-in.
  if (!q.state) return "restart";
  if (!saved || q.state !== saved.state) return "state";
  return q.code ? null : "exchange";
}

/** Code → user token; null on any failure (GitHub's body is never shown to the user). */
export async function exchangeCode(env: { GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string }, code: string, verifier: string, redirect_uri: string) {
  const r = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri, code_verifier: verifier }),
  }).catch(() => null);
  const t = r?.ok ? await r.json<{ access_token?: string; expires_in?: number }>().catch(() => null) : null;
  return t?.access_token ? { tok: t.access_token, ttl: t.expires_in ?? 8 * 3600 } : null;
}

/** Token → GitHub user; null on any failure. */
export async function fetchUser(tok: string) {
  const r = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${tok}`, "User-Agent": "githubkins", Accept: "application/vnd.github+json" } }).catch(() => null);
  const u = r?.ok ? await r.json<{ id?: number; login?: string }>().catch(() => null) : null;
  return u?.id && u.login ? { id: u.id, login: u.login } : null;
}

export const auth = new Hono<HonoEnv>()
  .use(async (c, next) => {
    const ok = await c.env.RL_AUTH?.limit({ key: c.req.header("cf-connecting-ip") ?? "local" });
    if (ok && !ok.success) return c.text("Too many requests", 429, { "Retry-After": "60" });
    await next();
  })
  .get("/login", async (c) => {
    const state = rand(), verifier = rand(48);
    await setSealed(c, "oauth", { state, verifier, back: c.req.query("back") ?? "/" }, 600);
    const u = new URL("https://github.com/login/oauth/authorize");
    u.search = new URLSearchParams({ client_id: c.env.GITHUB_CLIENT_ID, redirect_uri: redirectUri(c.req.url), state, code_challenge: await s256(verifier), code_challenge_method: "S256" }).toString();
    return c.redirect(u.toString());
  })
  .get("/callback", async (c) => {
    const o = await getSealed<{ state: string; verifier: string; back: string }>(c, "oauth");
    clearCookie(c, "oauth");
    const fail = (e: SignInError) => c.redirect(signInErrorUrl(e, o?.back));
    const check = callbackCheck(c.req.query(), o);
    if (check === "restart") return c.redirect("/auth/login");
    if (check) return fail(check);
    // callbackCheck returned null, so the saved state matched and `o` is set.
    const t = await exchangeCode(c.env, c.req.query("code")!, o!.verifier, redirectUri(c.req.url));
    if (!t) return fail("exchange");
    const me = await fetchUser(t.tok);
    if (!me) return fail("user");
    const s: Session = { tok: t.tok, exp: Math.floor(Date.now() / 1000) + t.ttl, uid: me.id, login: me.login };
    await setSealed(c, "s", s, t.ttl - 60);
    return c.redirect(safeBack(o!.back));
  })
  .post("/logout", csrf, async (c) => {
    const s = await getSealed<Session>(c, "s");
    clearCookie(c, "s");
    if (s) {
      await fetch(`https://api.github.com/applications/${c.env.GITHUB_CLIENT_ID}/token`, {
        method: "DELETE",
        headers: { Authorization: `Basic ${btoa(`${c.env.GITHUB_CLIENT_ID}:${c.env.GITHUB_CLIENT_SECRET}`)}`, "User-Agent": "githubkins", Accept: "application/vnd.github+json" },
        body: JSON.stringify({ access_token: s.tok }),
      }).catch(() => {});
    }
    return c.body(null, 204);
  });
