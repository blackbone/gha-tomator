import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { HonoEnv } from "./env";
import { exchangeCode, fetchUser, rand, redirectUri, startGitHub } from "./auth";
import { authLimit } from "./guard";
import { CODE_TTL, esc, manualCode, now, origin, page } from "./oauth";
import { seal, unseal } from "./session";

/**
 * Auth.md registration for agents without a callback URL (tech plan §5.4). Deviates from WorkOS user claims in two
 * documented ways: the claim names a GitHub login instead of an email, and the user copies the authorization code to
 * the agent instead of the agent polling. Stateless: the claim token and the verification request are sealed blobs.
 *
 * register (`POST /agent/identity`) → claim (`POST /agent/identity/claim`) → user opens `/agent/claim`, allows, signs
 * in with GitHub → `/auth/callback` shows a 60-second code → the agent exchanges it at `/oauth/token` with its verifier.
 */
type ClaimToken = { rid: string; n: string; exp: number };
/** The verification request: what the user approves, carried through consent and GitHub sign-in. */
export type ClaimReq = { rid: string; n: string; login: string; cc: string; o: string; exp: number };

const AAD = { token: "mclaim", req: "mcreq" };
const CLAIM_TTL = 600;
const LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const CHALLENGE = /^[\w-]{43,128}$/;
const DEFAULT_NAME = "MCP client";
/** WorkOS identity types this service does not offer, with WorkOS's error codes. */
const DISABLED = new Map([["identity_assertion", "issuer_not_enabled"], ["service_auth", "service_auth_not_enabled"]]);

const err = (c: Context, error: string, description: string, status = 400) =>
  c.json({ error, error_description: description }, status as 400, { "Cache-Control": "no-store" });
const onlyPost = (c: Context) => c.json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
const restart = "<p>No code was issued. Ask the agent that sent you here to start a new claim.</p>";

/** Handoff and result pages: no referrer at all, since no form leaves them. */
const PRIVATE = { "Referrer-Policy": "no-referrer" };
const failPage = (c: Context, title: string, text: string, status = 400) => page(c, `<h1>${title}</h1><p>${text}</p>${restart}`, status, PRIVATE);

/** A verification request for this origin that has not expired, or null. */
async function openReq(c: Context<HonoEnv>, v: unknown) {
  const r = await unseal<ClaimReq>(c.env, typeof v === "string" ? v : undefined, AAD.req);
  return r && r.o === origin(c) && r.exp >= now() ? r : null;
}
const expired = (c: Context) => failPage(c, "Request expired", "This approval link expired, was altered or belongs to another site.");

/** `/auth/callback` for a sign-in started by `/agent/claim`: a matching GitHub login sees a code to copy; nothing is redirected. */
export async function claimCallback(c: Context<HonoEnv>, o: { state: string; verifier: string; claim: ClaimReq }) {
  const q = c.req.query();
  if (q.error) return failPage(c, "Sign-in cancelled", "GitHub sign-in was cancelled or refused.");
  if (!q.state || q.state !== o.state || !q.code || o.claim.o !== origin(c) || o.claim.exp < now()) return expired(c);
  const t = await exchangeCode(c.env, q.code, o.verifier, redirectUri(c.req.url));
  const me = t && (await fetchUser(t.tok));
  if (!t || !me) return failPage(c, "Sign-in failed", "GitHub sign-in did not complete.", 502);
  if (me.login.toLowerCase() !== o.claim.login.toLowerCase())
    return failPage(c, "Wrong GitHub account", `The agent asked for <b>@${esc(o.claim.login)}</b>, but you signed in as <b>@${esc(me.login)}</b>. Switch GitHub accounts first if you meant to approve it.`, 403);
  const code = await manualCode(c, t, me, o.claim.rid, o.claim.cc);
  return page(
    c,
    `<h1>Copy this code to your agent</h1><p>Signed in as <b>@${esc(me.login)}</b>. Paste the code only into the agent that asked for access (<b>${esc(o.claim.n)}</b>, as it calls itself). It expires in ${CODE_TTL} seconds and works only with that agent's secret verifier.</p>
<textarea readonly rows="8" aria-label="Authorization code" spellcheck="false">${esc(code)}</textarea>
<p>Never share it with anyone else. If it expires, ask the agent to start a new claim.</p>`,
    200,
    PRIVATE,
  );
}

export const claim = new Hono<HonoEnv>()
  .use(authLimit)
  .use("/identity", cors())
  .use("/identity/claim", cors())
  /** Anonymous registration: a public client id and a sealed claim token; no access before a user claims it. */
  .post("/identity", async (c) => {
    const b = await c.req.json<{ type?: unknown; client_name?: unknown }>().catch(() => null);
    if (b?.type !== "anonymous") {
      return err(c, (typeof b?.type === "string" && DISABLED.get(b.type)) || "invalid_request", 'Only {"type":"anonymous"} is supported');
    }
    const name = b.client_name;
    if (name !== undefined && typeof name !== "string") return err(c, "invalid_request", "client_name must be a string");
    const n = (typeof name === "string" && name.trim().slice(0, 100)) || DEFAULT_NAME;
    const rid = `reg_${rand(16)}`, exp = now() + CLAIM_TTL;
    const claim_token = await seal(c.env, { rid, n, exp } satisfies ClaimToken, AAD.token);
    return c.json(
      { registration_id: rid, registration_type: "anonymous", claim_url: `${origin(c)}/agent/identity/claim`, claim_token, claim_token_expires: new Date(exp * 1000).toISOString() },
      200,
      { "Cache-Control": "no-store" },
    );
  })
  .all("/identity", onlyPost)
  /** Starts a claim for a GitHub login and PKCE challenge; GitHub is not asked, the sign-in checks the login. */
  .post("/identity/claim", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    const t = await unseal<ClaimToken>(c.env, typeof b?.claim_token === "string" ? b.claim_token : undefined, AAD.token);
    if (!t) return err(c, "invalid_claim_token", "Unknown claim_token; register again");
    if (t.exp < now()) return err(c, "claim_expired", "The claim_token expired; register again", 410);
    const login = b!.github_login, cc = b!.code_challenge;
    if (typeof login !== "string" || !LOGIN.test(login)) return err(c, "invalid_request", "github_login must be a GitHub username");
    if (b!.code_challenge_method !== "S256" || typeof cc !== "string" || !CHALLENGE.test(cc)) return err(c, "invalid_request", "PKCE S256 code_challenge required");
    const r = await seal(c.env, { rid: t.rid, n: t.n, login, cc, o: origin(c), exp: t.exp } satisfies ClaimReq, AAD.req);
    return c.json(
      { registration_id: t.rid, claim_attempt: { verification_uri: `${origin(c)}/agent/claim?${new URLSearchParams({ r })}`, expires_in: t.exp - now() } },
      200,
      { "Cache-Control": "no-store" },
    );
  })
  .all("/identity/claim", onlyPost)
  /** Consent before GitHub sign-in; approval is manual and same-origin only. */
  .get("/claim", async (c) => {
    const r = await openReq(c, c.req.query("r"));
    if (!r) return expired(c);
    return page(
      c,
      `<h1>Approve an agent?</h1><p><b>${esc(r.n)}</b> (name reported by the agent, not verified) asks to act on GitHub as <b>@${esc(r.login)}</b> through gha-tomator.</p>
<p>If you allow it and sign in as @${esc(r.login)}, it can read your repositories, including private ones, with their runs and logs, start workflows and publish CI changes, with your GitHub permissions.</p>
<p><b>Continue only if you started this request from your own agent.</b> Otherwise choose Deny.</p>
<form method="post" action="/agent/claim"><input type="hidden" name="r" value="${esc(c.req.query("r")!)}"><div class="row"><button name="ok" value="0">Deny</button><button class="ok" name="ok" value="1">Allow</button></div></form>`,
    );
  })
  .post("/claim", async (c) => {
    if (c.req.header("origin") !== origin(c)) return page(c, "<h1>Forbidden</h1>", 403);
    const f = await c.req.parseBody();
    const r = await openReq(c, f.r);
    if (!r) return expired(c);
    if (f.ok !== "1") return failPage(c, "Request denied", "You denied access. The agent gets nothing.", 200);
    return c.redirect(await startGitHub(c, { back: "/", claim: r }, r.login), 303);
  })
  .all("/claim", (c) => c.json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST" }));
