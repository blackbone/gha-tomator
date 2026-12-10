import { Hono } from "hono";
import type { HonoEnv, Session } from "./env";
import { clearCookie, getSealed, setSealed } from "./session";
import { csrf } from "./guard";

const rand = (n = 32) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function s256(v: string) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  return btoa(String.fromCharCode(...h)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const redirectUri = (url: string) => new URL("/auth/callback", url).toString();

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
    const code = c.req.query("code");
    // Installation flow without a prior /auth/login (setup_action=install) has no state: start a fresh sign-in.
    if (!o || !code || c.req.query("state") !== o.state) return c.redirect("/auth/login");
    const r = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: c.env.GITHUB_CLIENT_ID, client_secret: c.env.GITHUB_CLIENT_SECRET, code, redirect_uri: redirectUri(c.req.url), code_verifier: o.verifier }),
    });
    const t = await r.json<{ access_token?: string; expires_in?: number; error_description?: string }>();
    if (!t.access_token) return c.text(`Sign-in failed: ${t.error_description ?? r.status}`, 400);
    const u = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${t.access_token}`, "User-Agent": "githubkins", Accept: "application/vnd.github+json" } });
    if (!u.ok) return c.text(`Sign-in failed: /user ${u.status}`, 400);
    const me = await u.json<{ id: number; login: string }>();
    const ttl = t.expires_in ?? 8 * 3600;
    const s: Session = { tok: t.access_token, exp: Math.floor(Date.now() / 1000) + ttl, uid: me.id, login: me.login };
    await setSealed(c, "s", s, ttl - 60);
    return c.redirect(o.back.startsWith("/") && !o.back.startsWith("//") ? o.back : "/");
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
