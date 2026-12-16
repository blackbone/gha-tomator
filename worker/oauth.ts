import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { HonoEnv, Session } from "./env";
import { exchangeCode, fetchUser, redirectUri, refreshGh, s256, startGitHub, type GhTokens } from "./auth";
import { ACCESS_AAD, authLimit } from "./guard";
import { seal, unseal } from "./session";
import { signatureDirectory } from "./web-bot-auth";
import { agentHead } from "./agent";

/**
 * OAuth 2.1 authorization server for MCP clients (tech plan §5.4), wrapping GitHub App sign-in. Stateless: client ids,
 * codes and tokens are sealed blobs, so nothing is stored. Our access token is a sealed `Session`, our refresh token
 * a sealed GitHub refresh token. Codes come from a client redirect (`ru`) or the manual Auth.md handoff (`o`, see
 * ./claim.ts); each kind is sealed under its own AAD, so one can never be redeemed as the other.
 */
type Client = { n: string; ru: string[] };
/** The client's authorization request, carried through consent and GitHub sign-in. */
export type McpAuthReq = { cid: string; ru: string; st?: string; cc: string; n: string };
type Code = Session & { rt?: string; rexp?: number; cc: string; cid: string; cexp: number } & ({ ru: string } | { o: string });
type Refresh = { rt: string; rexp?: number; uid: number; login: string; cid: string };

const AAD = { client: "mcid", req: "mreq", code: "mcode", manual: "mmcode", refresh: "mrt" };
export const now = () => Math.floor(Date.now() / 1000);
/** Lifetime of an authorization code, redirected or copied by hand. */
export const CODE_TTL = 60;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** The one scope: the agent grant for MCP and /api, limited by GitHub App and user permissions. */
const SCOPE = "mcp";
const SCOPES = [SCOPE];

/** https, loopback http or a native app scheme; never script/data URLs or fragments. */
export function okRedirect(s: unknown): s is string {
  if (typeof s !== "string" || s.length > 512) return false;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  if (u.hash || ["javascript:", "data:", "file:", "vbscript:", "blob:"].includes(u.protocol)) return false;
  return u.protocol !== "http:" || LOOPBACK.has(u.hostname);
}

/** Exact match; a loopback redirect may use any port (RFC 8252 §7.3). */
export function redirectMatches(registered: string[], uri: string) {
  if (registered.includes(uri)) return true;
  const strip = (s: string) => {
    const u = new URL(s);
    if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname)) return null;
    u.port = "";
    return u.toString();
  };
  try {
    const x = strip(uri);
    return !!x && registered.some((r) => strip(r) === x);
  } catch {
    return false;
  }
}

const withQuery = (uri: string, q: Record<string, string | undefined>) => {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(q)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
};

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** A private, unframeable consent or result page without scripts or third-party resources; `headers` add to or override the defaults. */
export const page = (c: Context, body: string, status = 200, headers: Record<string, string> = {}) =>
  c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>gha-tomator</title>${agentHead(origin(c))}
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d1117;color:#e6edf3;font:15px/1.5 system-ui,sans-serif}
main{max-width:420px;padding:28px;border:1px solid #30363d;border-radius:12px;background:#161b22}h1{font-size:18px;margin:0 0 12px}
code{color:#79c0ff}p{color:#9da7b3}textarea{box-sizing:border-box;width:100%;padding:8px;border:1px solid #30363d;border-radius:6px;background:#0d1117;color:#79c0ff;font:13px/1.4 ui-monospace,monospace;word-break:break-all;resize:none}.row{display:flex;gap:8px;margin-top:20px}button{flex:1;padding:9px;border-radius:6px;border:1px solid #30363d;font:inherit;cursor:pointer;background:#21262d;color:#e6edf3}
button.ok{background:#238636;border-color:#2ea043}</style></head><body><main>${body}</main></body></html>`,
    status as 200,
    { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'", "X-Frame-Options": "DENY", "Cache-Control": "no-store", ...headers },
  );

/** RFC 6749 §5.2 error. */
const oauthErr = (c: Context, error: string, description?: string, status = 400) => c.json({ error, ...(description && { error_description: description }) }, status as 400, { "Cache-Control": "no-store" });

async function issue(c: Context<HonoEnv>, t: { tok: string; exp: number; uid: number; login: string; rt?: string; rexp?: number }, cid: string) {
  const at = await seal(c.env, { tok: t.tok, exp: t.exp, uid: t.uid, login: t.login } satisfies Session, ACCESS_AAD);
  const rt = t.rt ? await seal(c.env, { rt: t.rt, rexp: t.rexp, uid: t.uid, login: t.login, cid } satisfies Refresh, AAD.refresh) : undefined;
  return c.json({ access_token: at, token_type: "Bearer", expires_in: Math.max(0, t.exp - now() - 60), scope: SCOPE, ...(rt && { refresh_token: rt }) }, 200, { "Cache-Control": "no-store", Pragma: "no-cache" });
}
const expiry = (g: GhTokens) => ({ tok: g.tok, exp: now() + g.ttl, rt: g.rt, rexp: g.rttl ? now() + g.rttl : undefined });

/** `/auth/callback` for a sign-in started by `/oauth/authorize`: GitHub tokens → a sealed code for the MCP client. */
export async function mcpCallback(c: Context<HonoEnv>, o: { state: string; verifier: string; mcp: McpAuthReq }) {
  const q = c.req.query();
  const back = (p: Record<string, string>) => c.redirect(withQuery(o.mcp.ru, { ...p, state: o.mcp.st }));
  if (q.error) return back({ error: q.error === "access_denied" ? "access_denied" : "server_error" });
  if (!q.state || q.state !== o.state || !q.code) return page(c, "<h1>Sign-in failed</h1><p>The sign-in request expired or was tampered with. Start again from your agent.</p>", 400);
  const t = await exchangeCode(c.env, q.code, o.verifier, redirectUri(c.req.url));
  const me = t && (await fetchUser(t.tok));
  if (!t || !me) return back({ error: "server_error", error_description: "GitHub sign-in failed" });
  const code: Code = { ...expiry(t), uid: me.id, login: me.login, cc: o.mcp.cc, cid: o.mcp.cid, ru: o.mcp.ru, cexp: now() + CODE_TTL };
  return back({ code: await seal(c.env, code, AAD.code) });
}

/** A code for the manual handoff: bound to the registration, the PKCE challenge and this origin, never to a redirect. */
export const manualCode = (c: Context<HonoEnv>, t: GhTokens, me: { id: number; login: string }, cid: string, cc: string) =>
  seal(c.env, { ...expiry(t), uid: me.id, login: me.login, cc, cid, o: origin(c), cexp: now() + CODE_TTL } satisfies Code, AAD.manual);

export const origin = (c: Context) => new URL(c.req.url).origin;
export const resourceMetadataUrl = (c: Context) => `${origin(c)}/.well-known/oauth-protected-resource/mcp`;
/** RFC 9728 metadata; `resource` is the discovery URL with the well-known prefix removed. */
const protectedResource = (path: string) => (c: Context) =>
  c.json({ resource: origin(c) + path, authorization_servers: [origin(c)], scopes_supported: SCOPES, bearer_methods_supported: ["header"], resource_name: "gha-tomator" });

export const wellKnown = new Hono<HonoEnv>()
  .use(cors())
  .get("/http-message-signatures-directory", signatureDirectory)
  .get("/poppy.json", (c) => {
    const domain = new URL(c.req.url).hostname.replace(/^www\./, "");
    return c.json({ protocol_version: "0.1", organization: { name: "gha-tomator", domain }, web: {} });
  })
  .get("/oauth-protected-resource", protectedResource(""))
  .get("/oauth-protected-resource/mcp", protectedResource("/mcp"))
  .get("/oauth-authorization-server", (c) => {
    const o = origin(c);
    const identity = `${o}/agent/identity`, claim = `${identity}/claim`;
    return c.json({
      issuer: o,
      authorization_endpoint: `${o}/oauth/authorize`,
      token_endpoint: `${o}/oauth/token`,
      registration_endpoint: `${o}/oauth/register`,
      // Auth.md (§5.4): anonymous registration plus a GitHub-login claim with a manual code handoff. No polling grant,
      // assertion, event or revocation endpoints: the claim ends in the authorization_code grant below.
      agent_auth: {
        skill: `${o}/auth.md`,
        register_uri: identity,
        identity_endpoint: identity,
        claim_uri: claim,
        claim_endpoint: claim,
        identity_types_supported: ["anonymous"],
        anonymous: { credential_types_supported: ["access_token", "refresh_token"] },
      },
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: SCOPES,
    });
  });

export const oauth = new Hono<HonoEnv>()
  .use(authLimit)
  .use("/register", cors())
  .use("/token", cors())
  /** RFC 7591: the client id is the sealed registration, nothing is stored. */
  .post("/register", async (c) => {
    const b = await c.req.json<{ redirect_uris?: unknown; client_name?: unknown }>().catch(() => null);
    const ru = b?.redirect_uris;
    if (!Array.isArray(ru) || !ru.length || ru.length > 10 || !ru.every(okRedirect)) return oauthErr(c, "invalid_redirect_uri", "https, loopback http or an app scheme; at most 10");
    const n = typeof b!.client_name === "string" ? b!.client_name.slice(0, 100) : "MCP client";
    const client_id = await seal(c.env, { n, ru } satisfies Client, AAD.client);
    return c.json({ client_id, client_id_issued_at: now(), client_name: n, redirect_uris: ru, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
  })
  /** Consent page: a link that skips it could hand a token to any registered redirect once the user has authorized the App. */
  .get("/authorize", async (c) => {
    const q = c.req.query();
    const cl = await unseal<Client>(c.env, q.client_id, AAD.client);
    if (!cl || !q.redirect_uri || !redirectMatches(cl.ru, q.redirect_uri)) return page(c, "<h1>Unknown client</h1><p>The client id or redirect URI is not valid. Register the client again.</p>", 400);
    const fail = (error: string, d: string) => c.redirect(withQuery(q.redirect_uri!, { error, error_description: d, state: q.state }));
    if (q.response_type !== "code") return fail("unsupported_response_type", "code only");
    if (q.code_challenge_method !== "S256" || !/^[\w-]{43,128}$/.test(q.code_challenge ?? "")) return fail("invalid_request", "PKCE S256 required");
    const req = await seal(c.env, { cid: q.client_id!, ru: q.redirect_uri, st: q.state, cc: q.code_challenge!, n: cl.n, exp: now() + 600 }, AAD.req);
    const host = new URL(q.redirect_uri).host || new URL(q.redirect_uri).protocol;
    return page(
      c,
      `<h1>Connect an agent</h1><p><b>${esc(cl.n)}</b> (<code>${esc(host)}</code>) wants to use gha-tomator as you: read repositories and runs, start workflows and commit CI files with your GitHub permissions.</p>
<form method="post" action="/oauth/authorize"><input type="hidden" name="req" value="${esc(req)}"><div class="row"><button name="ok" value="0">Deny</button><button class="ok" name="ok" value="1">Allow</button></div></form>`,
    );
  })
  .post("/authorize", async (c) => {
    if (c.req.header("origin") !== origin(c)) return page(c, "<h1>Forbidden</h1>", 403);
    const f = await c.req.parseBody();
    const r = await unseal<McpAuthReq & { exp: number }>(c.env, typeof f.req === "string" ? f.req : undefined, AAD.req);
    if (!r || r.exp < now()) return page(c, "<h1>Request expired</h1><p>Start again from your agent.</p>", 400);
    if (f.ok !== "1") return c.redirect(withQuery(r.ru, { error: "access_denied", state: r.st }), 303);
    return c.redirect(await startGitHub(c, { back: "/", mcp: { cid: r.cid, ru: r.ru, st: r.st, cc: r.cc, n: r.n } }), 303);
  })
  .post("/token", async (c) => {
    const f = (await c.req.parseBody().catch(() => ({}))) as Record<string, string | undefined>;
    if (!f.client_id) return oauthErr(c, "invalid_client", "client_id required", 401);
    if (f.grant_type === "authorization_code") {
      // Only a manual code omits redirect_uri; with one, only a redirect code can open, so codes never cross over.
      const manual = !("redirect_uri" in f);
      const k = await unseal<Code>(c.env, f.code, manual ? AAD.manual : AAD.code);
      if (!k || k.cexp < now() || k.cid !== f.client_id || ("ru" in k ? k.ru !== f.redirect_uri : k.o !== origin(c))) return oauthErr(c, "invalid_grant");
      if (!f.code_verifier || (await s256(f.code_verifier)) !== k.cc) return oauthErr(c, "invalid_grant", "PKCE verification failed");
      return issue(c, k, k.cid);
    }
    if (f.grant_type === "refresh_token") {
      const r = await unseal<Refresh>(c.env, f.refresh_token, AAD.refresh);
      if (!r || r.cid !== f.client_id || (r.rexp && r.rexp < now())) return oauthErr(c, "invalid_grant");
      const g = await refreshGh(c.env, r.rt);
      if (!g) return oauthErr(c, "invalid_grant", "GitHub refused the refresh token; sign in again");
      return issue(c, { ...expiry(g), rt: g.rt ?? r.rt, uid: r.uid, login: r.login }, r.cid);
    }
    return oauthErr(c, "unsupported_grant_type");
  });
