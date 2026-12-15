import { describe, expect, it } from "vitest";
import { seal, unseal } from "../session";
import { call, cookieValue, mockGitHub, ORIGIN, refuse, setCookie, testEnv } from "./helpers";

/** E10 (tech plan §11): Auth.md registration, GitHub-login claim and manual code exchange, with mocked GitHub. */

const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const VERIFIER = "m".repeat(50);
const TOKEN_URL = "POST https://github.com/login/oauth/access_token";
const USER_URL = "GET https://api.github.com/user";
const now = () => Math.floor(Date.now() / 1000);

const json = (path: string, body: unknown, method = "POST") => call(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const form = (o: Record<string, string>, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(o).toString() });
const challenge = async (v = VERIFIER) => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
const rpc = (tok: string, body: unknown) => call("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` }, body: JSON.stringify(body) });
const codeOf = (html: string) => /<textarea[^>]*>([^<]+)<\/textarea>/.exec(html)?.[1];

async function metadata() {
  return (await (await call("/.well-known/oauth-authorization-server")).json<any>()).agent_auth as Record<string, string>;
}
async function register(client_name: unknown = "Claim <Bot>") {
  const res = await json(new URL((await metadata()).register_uri!).pathname, { type: "anonymous", client_name });
  return { res, r: await res.json<{ registration_id: string; registration_type: string; claim_url: string; claim_token: string; claim_token_expires: string }>() };
}
async function startClaim(github_login = "octo", body: Record<string, unknown> = {}) {
  const { r } = await register();
  const res = await json(new URL(r.claim_url).pathname, { claim_token: r.claim_token, github_login, code_challenge: await challenge(), code_challenge_method: "S256", ...body });
  return { reg: r, res, c: await res.json<{ registration_id: string; claim_attempt: { verification_uri: string; expires_in: number } }>() };
}
/** Consent → Allow → GitHub (mocked) → callback; `signedIn` is the GitHub login that actually signs in. */
async function approve(opts: { login?: string; signedIn?: string; callback?: (state: string) => string } = {}) {
  const { reg, c } = await startClaim(opts.login);
  const link = new URL(c.claim_attempt.verification_uri);
  const consent = await call(link.pathname + link.search);
  const html = await consent.text();
  const r = /name="r" value="([^"]+)"/.exec(html)![1]!;
  const go = await call("/agent/claim", form({ r, ok: "1" }, { Origin: ORIGIN }));
  const gh = new URL(go.headers.get("location")!);
  const cookie = `__Host-oauth=${cookieValue(setCookie(go, "__Host-oauth"))}`;
  const calls = mockGitHub({
    [TOKEN_URL]: () => Response.json({ access_token: "ghu_m1", expires_in: 28800, refresh_token: "ghr_m1", refresh_token_expires_in: 15897600 }),
    [USER_URL]: () => Response.json({ id: 9, login: opts.signedIn ?? "octo" }),
  });
  const state = gh.searchParams.get("state")!;
  const cb = await call(`/auth/callback?${opts.callback?.(state) ?? `code=ghcode&state=${state}`}`, { headers: { Cookie: cookie } });
  const page = await cb.text();
  return { reg, link, consent, html, go, gh, cookie, calls, cb, page, code: codeOf(page) };
}
const exchange = (o: Record<string, string>) => call("/oauth/token", form({ grant_type: "authorization_code", code_verifier: VERIFIER, ...o }));
const expectInvalidGrant = async (r: Response) => {
  expect(r.status).toBe(400);
  expect((await r.json<any>()).error).toBe("invalid_grant");
};

describe("Auth.md discovery", () => {
  it("advertises anonymous registration and the claim endpoints, and keeps RFC 7591 registration", async () => {
    const as = await (await call("/.well-known/oauth-authorization-server")).json<any>();
    expect(as.agent_auth).toEqual({
      skill: `${ORIGIN}/auth.md`,
      register_uri: `${ORIGIN}/agent/identity`,
      identity_endpoint: `${ORIGIN}/agent/identity`,
      claim_uri: `${ORIGIN}/agent/identity/claim`,
      claim_endpoint: `${ORIGIN}/agent/identity/claim`,
      identity_types_supported: ["anonymous"],
      anonymous: { credential_types_supported: ["access_token", "refresh_token"] },
    });
    expect(as.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(as.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(as).not.toHaveProperty("revocation_endpoint");
  });
});

describe("POST /agent/identity", () => {
  it("registers anonymously with a public id and a ten-minute sealed claim token", async () => {
    const { res, r } = await register();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(r.registration_id).toMatch(/^reg_[\w-]{20,}$/);
    expect(r.registration_type).toBe("anonymous");
    expect(r.claim_url).toBe(`${ORIGIN}/agent/identity/claim`);
    const left = Date.parse(r.claim_token_expires) / 1000 - now();
    expect(left).toBeGreaterThan(590);
    expect(left).toBeLessThanOrEqual(600);
    expect(await unseal(testEnv, r.claim_token, "mclaim")).toMatchObject({ rid: r.registration_id, n: "Claim <Bot>" });
    expect((await register()).r.registration_id).not.toBe(r.registration_id);
  });

  it("bounds the name and defaults it", async () => {
    const long = (await register("x".repeat(500))).r;
    expect((await unseal<{ n: string }>(testEnv, long.claim_token, "mclaim"))!.n).toHaveLength(100);
    const none = await json("/agent/identity", { type: "anonymous" });
    expect((await unseal<{ n: string }>(testEnv, (await none.json<any>()).claim_token, "mclaim"))!.n).toBe("MCP client");
    expect((await register(42)).res.status).toBe(400);
  });

  it.each([
    [{ type: "service_auth", login_hint: "a@b.c" }, "service_auth_not_enabled"],
    [{ type: "identity_assertion" }, "issuer_not_enabled"],
    [{ type: "github" }, "invalid_request"],
    [{}, "invalid_request"],
  ])("rejects %j with %s", async (body, error) => {
    const r = await json("/agent/identity", body);
    expect(r.status).toBe(400);
    expect((await r.json<any>()).error).toBe(error);
  });

  it.each(["/agent/identity", "/agent/identity/claim"])("answers other methods on %s with 405 JSON", async (path) => {
    const r = await call(path);
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
    expect(r.headers.get("content-type")).toMatch(/^application\/json\b/);
  });

  it("is rate limited by IP", async () => {
    expect((await call("/agent/identity", { method: "POST", body: "{}" }, { RL_AUTH: refuse })).status).toBe(429);
  });
});

describe("POST /agent/identity/claim", () => {
  it("returns a same-origin verification link without the claim token, without calling GitHub", async () => {
    const calls = mockGitHub({});
    const { reg, res, c } = await startClaim();
    expect(res.status).toBe(200);
    expect(c.registration_id).toBe(reg.registration_id);
    const link = new URL(c.claim_attempt.verification_uri);
    expect(link.origin + link.pathname).toBe(`${ORIGIN}/agent/claim`);
    expect(c.claim_attempt.verification_uri).not.toContain(reg.claim_token);
    expect(c.claim_attempt.verification_uri).not.toContain(VERIFIER);
    expect(c.claim_attempt.expires_in).toBeGreaterThan(590);
    expect(c.claim_attempt.expires_in).toBeLessThanOrEqual(600);
    expect(await unseal(testEnv, link.searchParams.get("r")!, "mcreq")).toMatchObject({ rid: reg.registration_id, login: "octo", cc: await challenge(), o: ORIGIN });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["an invalid login", { github_login: "-bad-" }],
    ["a too long login", { github_login: "a".repeat(40) }],
    ["a plain challenge", { code_challenge_method: "plain" }],
    ["a short challenge", { code_challenge: "abc" }],
  ])("rejects %s", async (_, body) => {
    const { res, c } = await startClaim("octo", body);
    expect(res.status).toBe(400);
    expect((c as unknown as { error: string }).error).toBe("invalid_request");
  });

  it("rejects an unknown or tampered claim token and an expired one", async () => {
    const base = { github_login: "octo", code_challenge: await challenge(), code_challenge_method: "S256" };
    const bad = await json("/agent/identity/claim", { ...base, claim_token: "garbage.token" });
    expect(bad.status).toBe(400);
    expect((await bad.json<any>()).error).toBe("invalid_claim_token");
    const old = await json("/agent/identity/claim", { ...base, claim_token: await seal(testEnv, { rid: "reg_old", n: "x", exp: now() - 1 }, "mclaim") });
    expect(old.status).toBe(410);
    expect((await old.json<any>()).error).toBe("claim_expired");
  });

  it("never accepts a claim token as a bearer credential", async () => {
    const { r } = await register();
    expect((await rpc(r.claim_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await call("/api/me", { headers: { Authorization: `Bearer ${r.claim_token}` } })).status).toBe(401);
  });
});

describe("/agent/claim consent", () => {
  it("shows the escaped client, the intended login, the access and a warning on a private, script-free page", async () => {
    const { reg, link, consent, html } = await (async () => {
      const s = await startClaim();
      const link = new URL(s.c.claim_attempt.verification_uri);
      const consent = await call(link.pathname + link.search);
      return { reg: s.reg, link, consent, html: await consent.text() };
    })();
    expect(consent.status).toBe(200);
    expect(html).toContain("Claim &#60;Bot&#62;");
    expect(html).not.toContain("<Bot>");
    expect(html).toContain("@octo");
    for (const text of ["private", "logs", "start workflows", "publish CI changes", "Continue only if you started this request"]) expect(html).toContain(text);
    expect(html).toContain('name="ok" value="0"');
    expect(html).not.toMatch(/<script|toolname/i);
    expect(html).not.toContain(reg.claim_token);
    expect(consent.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(consent.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(consent.headers.get("x-frame-options")).toBe("DENY");
    expect(consent.headers.get("cache-control")).toBe("no-store");
    expect(link.search).not.toContain(VERIFIER);
  });

  it.each([
    ["a tampered link", async () => "garbage.value"],
    ["an expired link", async () => seal(testEnv, { rid: "reg_x", n: "x", login: "octo", cc: await challenge(), o: ORIGIN, exp: now() - 1 }, "mcreq")],
    ["a link for another origin", async () => seal(testEnv, { rid: "reg_x", n: "x", login: "octo", cc: await challenge(), o: "https://evil.example", exp: now() + 600 }, "mcreq")],
    ["a claim token as the link", async () => (await register()).r.claim_token],
  ])("refuses %s with no way to approve", async (_, r) => {
    const v = await r();
    const res = await call(`/agent/claim?${new URLSearchParams({ r: v })}`);
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("Allow");
    const post = await call("/agent/claim", form({ r: v, ok: "1" }, { Origin: ORIGIN }));
    expect(post.status).toBe(400);
    expect(setCookie(post, "__Host-oauth")).toBeUndefined();
  });

  it("refuses a cross-origin approval and ends a denial without signing in", async () => {
    const { c } = await startClaim();
    const r = new URL(c.claim_attempt.verification_uri).searchParams.get("r")!;
    const forged = await call("/agent/claim", form({ r, ok: "1" }, { Origin: "https://evil.example" }));
    expect(forged.status).toBe(403);
    expect(setCookie(forged, "__Host-oauth")).toBeUndefined();
    const deny = await call("/agent/claim", form({ r, ok: "0" }, { Origin: ORIGIN }));
    expect(deny.status).toBe(200);
    expect(deny.headers.get("location")).toBeNull();
    expect(setCookie(deny, "__Host-oauth")).toBeUndefined();
    const text = await deny.text();
    expect(text).toContain("denied");
    expect(text).toContain("start a new claim");
    expect(codeOf(text)).toBeUndefined();
  });

  it("sends Allow to GitHub with PKCE, our callback and the intended login, keeping the claim apart from redirect clients", async () => {
    const { reg, go, gh } = await approve();
    expect(go.status).toBe(303);
    expect(gh.origin + gh.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(gh.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(gh.searchParams.get("code_challenge_method")).toBe("S256");
    expect(gh.searchParams.get("login")).toBe("octo");
    const saved = await unseal<any>(testEnv, cookieValue(setCookie(go, "__Host-oauth")), "oauth");
    expect(saved.mcp).toBeUndefined();
    expect(saved.claim).toMatchObject({ rid: reg.registration_id, login: "octo", cc: await challenge() });
    expect(gh.searchParams.get("code_challenge")).toBe(await challenge(saved.verifier));
  });
});

describe("/auth/callback for a claim", () => {
  it("shows a 60-second code to the matching login on a private page and never redirects it", async () => {
    const { reg, cb, page, code, calls } = await approve();
    expect(cb.status).toBe(200);
    expect(cb.headers.get("location")).toBeNull();
    expect(cb.headers.get("referrer-policy")).toBe("no-referrer");
    expect(cb.headers.get("cache-control")).toBe("no-store");
    expect(cb.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(setCookie(cb, "__Host-oauth")).toMatch(/Max-Age=0/);
    expect(setCookie(cb, "__Host-s")).toBeUndefined();
    expect(page).toContain("@octo");
    expect(page).toContain("60 seconds");
    expect(page).not.toMatch(/<script/i);
    expect(page).not.toContain("ghu_m1");
    const sealed = await unseal<any>(testEnv, code, "mmcode");
    expect(sealed).toMatchObject({ cid: reg.registration_id, cc: await challenge(), o: ORIGIN, uid: 9, login: "octo" });
    expect(sealed.cexp - now()).toBeLessThanOrEqual(60);
    expect(sealed).not.toHaveProperty("ru");
    expect(await calls[0]!.json()).toMatchObject({ code: "ghcode", redirect_uri: `${ORIGIN}/auth/callback` });
  });

  it("compares the login case-insensitively", async () => {
    expect((await approve({ login: "Octo-Cat", signedIn: "octo-cat" })).code).toBeTruthy();
  });

  it.each<[string, Parameters<typeof approve>[0], number, string]>([
    ["a different GitHub account", { signedIn: "mallory" }, 403, "@mallory"],
    ["a GitHub denial", { callback: (s) => `error=access_denied&state=${s}` }, 400, "cancelled"],
    ["a tampered state", { callback: () => "code=ghcode&state=forged" }, 400, "expired"],
    ["a missing code", { callback: (s) => `state=${s}` }, 400, "expired"],
  ])("issues no code for %s and explains how to restart", async (_, opts, status, text) => {
    const { cb, page, code } = await approve(opts);
    expect(cb.status).toBe(status);
    expect(cb.headers.get("location")).toBeNull();
    expect(code).toBeUndefined();
    expect(page).toContain(text);
    expect(page).toContain("start a new claim");
  });

  it("issues no code when the claim expired during sign-in", async () => {
    const claim = { rid: "reg_x", n: "x", login: "octo", cc: await challenge(), o: ORIGIN, exp: now() - 1 };
    const cookie = `__Host-oauth=${await seal(testEnv, { state: "st", verifier: "v".repeat(64), back: "/", claim }, "oauth")}`;
    const calls = mockGitHub({});
    const cb = await call("/auth/callback?code=ghcode&state=st", { headers: { Cookie: cookie } });
    expect(cb.status).toBe(400);
    expect(codeOf(await cb.text())).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("issues no code when GitHub sign-in fails", async () => {
    const { reg, c } = await startClaim();
    const r = new URL(c.claim_attempt.verification_uri).searchParams.get("r")!;
    const go = await call("/agent/claim", form({ r, ok: "1" }, { Origin: ORIGIN }));
    mockGitHub({ [TOKEN_URL]: () => new Response("bad", { status: 500 }) });
    const cb = await call(`/auth/callback?code=ghcode&state=${new URL(go.headers.get("location")!).searchParams.get("state")}`, { headers: { Cookie: `__Host-oauth=${cookieValue(setCookie(go, "__Host-oauth"))}` } });
    expect(cb.status).toBe(502);
    expect(codeOf(await cb.text())).toBeUndefined();
    expect(reg.registration_id).toBeTruthy();
  });
});

describe("manual code exchange", () => {
  it("issues the usual bearer and refresh tokens for the registration, which work on /mcp and refresh (A20)", async () => {
    const { reg, code } = await approve();
    const res = await exchange({ code: code!, client_id: reg.registration_id });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const t = await res.json<any>();
    expect(t).toMatchObject({ token_type: "Bearer", scope: "mcp" });
    expect(t.expires_in).toBeGreaterThan(28000);
    expect(await unseal(testEnv, t.access_token, "mat")).toMatchObject({ tok: "ghu_m1", uid: 9, login: "octo" });
    expect(await unseal(testEnv, t.refresh_token, "mrt")).toMatchObject({ rt: "ghr_m1", cid: reg.registration_id });

    const list = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json<any>();
    expect(list.result.tools.length).toBeGreaterThan(0);
    const calls = mockGitHub({ "GET https://api.github.com/repos/octo/app/actions/runs?per_page=30": () => Response.json({ total_count: 0, workflow_runs: [] }) });
    const runs = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_runs", arguments: { owner: "octo", repo: "app" } } })).json<any>();
    expect(runs.result.isError).toBeFalsy();
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer ghu_m1");

    mockGitHub({ [TOKEN_URL]: () => Response.json({ access_token: "ghu_m2", expires_in: 28800, refresh_token: "ghr_m2" }) });
    const other = await call("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: "reg_other" }));
    await expectInvalidGrant(other);
    const r = await call("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: reg.registration_id }));
    expect(r.status).toBe(200);
    expect(await unseal(testEnv, (await r.json<any>()).access_token, "mat")).toMatchObject({ tok: "ghu_m2", uid: 9 });
  });

  it("rejects a wrong verifier, another client, a supplied redirect, an expired or foreign code", async () => {
    const { reg, code } = await approve();
    const base = { code: code!, client_id: reg.registration_id };
    await expectInvalidGrant(await exchange({ ...base, code_verifier: "w".repeat(50) }));
    await expectInvalidGrant(await exchange({ ...base, client_id: "reg_other" }));
    await expectInvalidGrant(await exchange({ ...base, redirect_uri: "https://agent.example/cb" }));
    await expectInvalidGrant(await exchange({ ...base, redirect_uri: "" }));
    const sealed = (await unseal<any>(testEnv, code, "mmcode"))!;
    await expectInvalidGrant(await exchange({ ...base, code: await seal(testEnv, { ...sealed, cexp: now() - 1 }, "mmcode") }));
    await expectInvalidGrant(await exchange({ ...base, code: await seal(testEnv, { ...sealed, o: "https://evil.example" }, "mmcode") }));
    await expectInvalidGrant(await exchange({ ...base, code: reg.claim_token }));
    // Still valid after the failures: nothing was consumed by them.
    expect((await exchange(base)).status).toBe(200);
  });

  it("never lets a redirect code stand in for a manual one, or the reverse", async () => {
    const { reg, code } = await approve();
    const ru = "https://agent.example/cb";
    // A redirect client's code, sealed exactly as /auth/callback does for /oauth/authorize.
    const redirectCode = await seal(testEnv, { tok: "ghu_r", exp: now() + 3600, uid: 9, login: "octo", cc: await challenge(), cid: reg.registration_id, ru, cexp: now() + 60 }, "mcode");
    await expectInvalidGrant(await exchange({ code: redirectCode, client_id: reg.registration_id }));
    expect((await exchange({ code: redirectCode, client_id: reg.registration_id, redirect_uri: ru })).status).toBe(200);
    await expectInvalidGrant(await exchange({ code: code!, client_id: reg.registration_id, redirect_uri: ru }));
    // A manual registration id is not a redirect client.
    expect((await call(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: reg.registration_id, redirect_uri: ru, code_challenge: await challenge(), code_challenge_method: "S256" })}`)).status).toBe(400);
  });

  it("never accepts the handoff code as a bearer credential", async () => {
    const { code } = await approve();
    expect((await rpc(code!, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });
});
