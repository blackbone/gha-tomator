import { Hono, type Context } from "hono";
import type { HonoEnv, Session } from "./env";
import { b64u, clearCookie, getSealed, setSealed } from "./session";
import { authLimit, csrf } from "./guard";
import { safeBack, signInErrorUrl, type SignInError } from "../shared/auth";
import { mcpCallback, type McpAuthReq } from "./oauth";
import { claimCallback, type ClaimReq } from "./claim";

export const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
export async function s256(v: string) {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v))));
}
export const redirectUri = (url: string) => new URL("/auth/callback", url).toString();

/** The sealed `oauth` cookie between a GitHub sign-in and `/auth/callback`: a browser sign-in, a redirect client (`mcp`) or a manual Auth.md claim (`claim`). */
export type SignIn = { state: string; verifier: string; back: string; mcp?: McpAuthReq; claim?: ClaimReq };

/** Seals a fresh state and PKCE verifier with `saved` into the `oauth` cookie; returns GitHub's authorize URL. `login` suggests the account to GitHub. */
export async function startGitHub(c: Context<HonoEnv>, saved: Omit<SignIn, "state" | "verifier">, login?: string) {
  const state = rand(), verifier = rand(48);
  await setSealed(c, "oauth", { ...saved, state, verifier } satisfies SignIn, 600);
  const u = new URL("https://github.com/login/oauth/authorize");
  u.search = new URLSearchParams({ client_id: c.env.GITHUB_CLIENT_ID, redirect_uri: redirectUri(c.req.url), state, code_challenge: await s256(verifier), code_challenge_method: "S256", ...(login && { login }) }).toString();
  return u.toString();
}

/** Classifies the callback query before any network call; null = state is ours, go exchange `code`. */
export function callbackCheck(q: { code?: string; state?: string; error?: string }, saved: { state: string } | null): SignInError | "restart" | null {
  if (q.error) return q.error === "access_denied" ? "denied" : "exchange";
  // Installation flow without a prior /auth/login (setup_action=install) has no state: start a fresh sign-in.
  if (!q.state) return "restart";
  if (!saved || q.state !== saved.state) return "state";
  return q.code ? null : "exchange";
}

type Creds = { GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string };
export type GhTokens = { tok: string; ttl: number; rt?: string; rttl?: number };

/** POST to GitHub's token endpoint; null on any failure (GitHub's body is never shown to the user). */
async function tokenCall(env: Creds, body: Record<string, string>): Promise<GhTokens | null> {
  const r = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, ...body }),
  }).catch(() => null);
  const t = r?.ok ? await r.json<{ access_token?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number }>().catch(() => null) : null;
  return t?.access_token ? { tok: t.access_token, ttl: t.expires_in ?? 8 * 3600, rt: t.refresh_token, rttl: t.refresh_token_expires_in } : null;
}

/** Code → user token (+ refresh token when the App has expiring tokens). */
export const exchangeCode = (env: Creds, code: string, verifier: string, redirect_uri: string) => tokenCall(env, { code, redirect_uri, code_verifier: verifier });
/** Refresh token → new pair; GitHub rotates the refresh token. */
export const refreshGh = (env: Creds, rt: string) => tokenCall(env, { grant_type: "refresh_token", refresh_token: rt });

/** Token → GitHub user; null on any failure. */
export async function fetchUser(tok: string) {
  const r = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${tok}`, "User-Agent": "gha-tomator", Accept: "application/vnd.github+json" } }).catch(() => null);
  const u = r?.ok ? await r.json<{ id?: number; login?: string }>().catch(() => null) : null;
  return u?.id && u.login ? { id: u.id, login: u.login } : null;
}

export const auth = new Hono<HonoEnv>()
  .use(authLimit)
  .get("/login", async (c) => c.redirect(await startGitHub(c, { back: c.req.query("back") ?? "/" })))
  .get("/callback", async (c) => {
    const o = await getSealed<SignIn>(c, "oauth");
    clearCookie(c, "oauth");
    if (o?.mcp) return mcpCallback(c, { ...o, mcp: o.mcp });
    if (o?.claim) return claimCallback(c, { ...o, claim: o.claim });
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
        headers: { Authorization: `Basic ${btoa(`${c.env.GITHUB_CLIENT_ID}:${c.env.GITHUB_CLIENT_SECRET}`)}`, "User-Agent": "gha-tomator", Accept: "application/vnd.github+json" },
        body: JSON.stringify({ access_token: s.tok }),
      }).catch(() => {});
    }
    return c.body(null, 204);
  });
