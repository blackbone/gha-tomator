import { describe, expect, it } from "vitest";
import { unseal } from "../session";
import { call, cookieValue, mockGitHub, ORIGIN, setCookie, testEnv } from "./helpers";

const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const VERIFIER = "v".repeat(50);
const CLIENT_CB = "https://agent.example/cb";
const TOKEN_URL = "POST https://github.com/login/oauth/access_token";
const USER_URL = "GET https://api.github.com/user";

const form = (o: Record<string, string>) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
const register = async (redirect_uris: unknown = [CLIENT_CB]) => call("/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Test <Agent>", redirect_uris }) });

/** Register → consent → GitHub → callback → code; `scope` is sent only when given. */
async function signIn(scope?: string) {
  const { client_id } = await (await register()).json<{ client_id: string }>();
  const cc = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER)));
  const consent = await call(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: CLIENT_CB, state: "cs", code_challenge: cc, code_challenge_method: "S256", ...(scope !== undefined && { scope }) })}`);
  const html = await consent.text();
  const req = /name="req" value="([^"]+)"/.exec(html)![1]!;
  const go = await call("/oauth/authorize", { ...form({ req, ok: "1" }), headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN } });
  const gh = new URL(go.headers.get("location")!);
  const cookie = `__Host-oauth=${cookieValue(setCookie(go, "__Host-oauth"))}`;
  mockGitHub({
    [TOKEN_URL]: () => Response.json({ access_token: "ghu_a1", expires_in: 28800, refresh_token: "ghr_r1", refresh_token_expires_in: 15897600 }),
    [USER_URL]: () => Response.json({ id: 7, login: "octo" }),
  });
  const cb = await call(`/auth/callback?code=ghcode&state=${gh.searchParams.get("state")}`, { headers: { Cookie: cookie } });
  return { client_id, consent, html, go, gh, cb, back: new URL(cb.headers.get("location")!) };
}

async function tokens(scope?: string) {
  const { client_id, back } = await signIn(scope);
  const res = await call("/oauth/token", form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id, redirect_uri: CLIENT_CB, code_verifier: VERIFIER }));
  return { client_id, res, t: await res.json<{ access_token: string; refresh_token: string; expires_in: number; scope: string }>() };
}
const rpc = (tok: string | null, body: unknown) => call("/mcp", { method: "POST", headers: { "Content-Type": "application/json", ...(tok && { Authorization: `Bearer ${tok}` }) }, body: JSON.stringify(body) });

describe("MCP OAuth", () => {
  it.each([
    ["/.well-known/oauth-protected-resource", ORIGIN],
    ["/.well-known/oauth-protected-resource/mcp", `${ORIGIN}/mcp`],
  ])("serves %s unauthenticated for its own resource", async (path, resource) => {
    const r = await call(path);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^application\/json\b/);
    expect(await r.json()).toEqual({ resource, authorization_servers: [ORIGIN], scopes_supported: ["mcp"], bearer_methods_supported: ["header"], resource_name: "gha-tomator" });
  });

  it("serves authorization server metadata with the mcp scope", async () => {
    const as = await (await call("/.well-known/oauth-authorization-server")).json<any>();
    expect(as).toMatchObject({ issuer: ORIGIN, token_endpoint: `${ORIGIN}/oauth/token`, registration_endpoint: `${ORIGIN}/oauth/register`, code_challenge_methods_supported: ["S256"], scopes_supported: ["mcp"] });
    expect(as.agent_auth).toEqual({ skill: `${ORIGIN}/auth.md`, register_uri: `${ORIGIN}/oauth/register`, identity_types_supported: ["github"], github: { credential_types_supported: ["access_token", "refresh_token"] } });
  });

  it.each([[undefined], ["mcp"]])("grants mcp for scope %s with the same access", async (scope) => {
    const { res, t } = await tokens(scope);
    expect(res.status).toBe(200);
    expect(t.scope).toBe("mcp");
    expect(await unseal(testEnv, t.access_token, "mat")).toMatchObject({ tok: "ghu_a1", uid: 7, login: "octo" });
  });

  it("rejects an unknown scope back to the client", async () => {
    const { client_id } = await (await register()).json<{ client_id: string }>();
    const r = await call(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: CLIENT_CB, state: "cs", scope: "mcp repo", code_challenge: "x".repeat(43), code_challenge_method: "S256" })}`);
    const back = new URL(r.headers.get("location")!);
    expect(back.searchParams.get("error")).toBe("invalid_scope");
    expect(back.searchParams.get("state")).toBe("cs");
  });

  it.each([[["javascript:alert(1)"]], [["http://evil.example/cb"]], [[]], ["x"]])("rejects redirect uris %j", async (ru) => {
    expect((await register(ru)).status).toBe(400);
  });

  it("accepts loopback http on any port and native schemes", async () => {
    const { client_id } = await (await register(["http://127.0.0.1:3000/cb", "cursor://auth"])).json<any>();
    const q = (ru: string) => `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: ru, code_challenge: "x".repeat(43), code_challenge_method: "S256" })}`;
    expect((await call(q("http://127.0.0.1:5555/cb"))).status).toBe(200);
    expect((await call(q("cursor://auth"))).status).toBe(200);
    expect((await call(q("http://127.0.0.1:5555/other"))).status).toBe(400);
  });

  it("shows an escaped, non-frameable consent page and rejects an unregistered redirect", async () => {
    const { consent, html } = await signIn();
    expect(consent.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(html).toContain("Test &#60;Agent&#62;");
    expect(html).not.toContain("<Agent>");
    const { client_id } = await (await register()).json<any>();
    expect((await call(`/oauth/authorize?client_id=${encodeURIComponent(client_id)}&redirect_uri=https://evil.example/cb`)).status).toBe(400);
  });

  it("refuses a cross-origin consent post and sends Deny back to the client", async () => {
    const { html } = await signIn();
    const req = /name="req" value="([^"]+)"/.exec(html)![1]!;
    expect((await call("/oauth/authorize", { ...form({ req, ok: "1" }), headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" } })).status).toBe(403);
    const deny = await call("/oauth/authorize", { ...form({ req, ok: "0" }), headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN } });
    expect(deny.headers.get("location")).toBe(`${CLIENT_CB}?error=access_denied&state=cs`);
  });

  it("goes to GitHub through the browser callback and returns a code to the client", async () => {
    const { gh, back } = await signIn();
    expect(gh.origin + gh.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(gh.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(back.origin + back.pathname).toBe(CLIENT_CB);
    expect(back.searchParams.get("state")).toBe("cs");
    expect(back.searchParams.get("code")).toBeTruthy();
  });

  it("exchanges the code with PKCE for a bearer session and a refresh token", async () => {
    const { res, t } = await tokens();
    expect(res.status).toBe(200);
    expect(t.expires_in).toBeGreaterThan(28000);
    expect(await unseal(testEnv, t.access_token, "mat")).toMatchObject({ tok: "ghu_a1", uid: 7, login: "octo" });
    expect(await unseal(testEnv, t.refresh_token, "mrt")).toMatchObject({ rt: "ghr_r1" });
  });

  it("rejects a wrong verifier, client or redirect", async () => {
    const { client_id, back } = await signIn();
    const code = back.searchParams.get("code")!;
    const base = { grant_type: "authorization_code", code, client_id, redirect_uri: CLIENT_CB, code_verifier: VERIFIER };
    for (const bad of [{ code_verifier: "w".repeat(50) }, { client_id: "other" }, { redirect_uri: "https://agent.example/x" }]) {
      const r = await call("/oauth/token", form({ ...base, ...bad }));
      expect(r.status).toBe(400);
      expect((await r.json<any>()).error).toBe("invalid_grant");
    }
  });

  it("refreshes through GitHub and rotates both tokens", async () => {
    const { client_id, t } = await tokens();
    const calls = mockGitHub({ [TOKEN_URL]: () => Response.json({ access_token: "ghu_a2", expires_in: 28800, refresh_token: "ghr_r2", refresh_token_expires_in: 15897600 }) });
    const r = await call("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id }));
    const n = await r.json<any>();
    expect(n.scope).toBe("mcp");
    expect(await calls[0]!.json()).toMatchObject({ grant_type: "refresh_token", refresh_token: "ghr_r1", client_secret: "test-client-secret" });
    expect(await unseal(testEnv, n.access_token, "mat")).toMatchObject({ tok: "ghu_a2", uid: 7 });
    expect(await unseal(testEnv, n.refresh_token, "mrt")).toMatchObject({ rt: "ghr_r2" });
    // A refresh token is not an access token and vice versa.
    expect((await rpc(t.refresh_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await call("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.access_token, client_id }))).status).toBe(400);
  });

  it("answers invalid_grant when GitHub refuses the refresh", async () => {
    const { client_id, t } = await tokens();
    mockGitHub({ [TOKEN_URL]: () => Response.json({ error: "bad_refresh_token" }) });
    const r = await call("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id }));
    expect(r.status).toBe(400);
    expect((await r.json<any>()).error).toBe("invalid_grant");
  });
});

describe("/mcp", () => {
  it("publishes the MCP server card without authentication", async () => {
    const res = await call("/.well-known/mcp/server-card.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json\b/);
    expect(await res.json()).toMatchObject({
      serverInfo: { name: "gha-tomator", version: "1.0.0" },
      transport: { type: "streamable-http", endpoint: `${ORIGIN}/mcp` },
      capabilities: { tools: {} },
    });
  });

  it("asks for auth with the MCP resource metadata", async () => {
    const r = await rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(r.status).toBe(401);
    const url = /resource_metadata="([^"]+)"/.exec(r.headers.get("www-authenticate")!)![1]!;
    expect(url).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(await (await call(new URL(url).pathname)).json()).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN], scopes_supported: ["mcp"] });
  });

  it("initializes, lists tools and acknowledges notifications", async () => {
    const { t } = await tokens();
    const init = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json<any>();
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "gha-tomator" }, capabilities: { tools: {} } });
    expect((await rpc(t.access_token, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json<any>();
    expect(list.result.tools.map((x: any) => x.name)).toEqual(["list_repos", "list_workflows", "list_runs", "get_run", "get_job_log", "get_file", "get_ci_tree", "dispatch", "publish"]);
  });

  it("calls /api with the bearer token", async () => {
    const { t } = await tokens();
    const calls = mockGitHub({ "GET https://api.github.com/repos/octo/app/actions/runs?branch=main&per_page=30": () => Response.json({ total_count: 1, workflow_runs: [{ id: 5, status: "completed", conclusion: "success" }] }) });
    const r = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_runs", arguments: { owner: "octo", repo: "app", branch: "main" } } })).json<any>();
    expect(JSON.parse(r.result.content[0].text)).toMatchObject({ total: 1, runs: [{ id: 5, conclusion: "success" }] });
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer ghu_a1");
  });

  it("dispatches without CSRF headers (bearer)", async () => {
    const { t } = await tokens();
    const calls = mockGitHub({ "POST https://api.github.com/repos/octo/app/actions/workflows/deploy.yml/dispatches": () => Response.json({ workflow_run_id: 99 }) });
    const r = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "dispatch", arguments: { owner: "octo", repo: "app", workflow: "deploy.yml", ref: "main", inputs: { env: "prod" } } } })).json<any>();
    expect(JSON.parse(r.result.content[0].text)).toMatchObject({ workflow_run_id: 99 });
    expect(await calls[0]!.json()).toMatchObject({ ref: "main", inputs: { env: "prod" } });
  });

  it("returns GitHub errors as tool errors and a revoked token as 401", async () => {
    const { t } = await tokens();
    mockGitHub({
      "GET https://api.github.com/repos/octo/app/actions/workflows?per_page=100": () => Response.json({ message: "Not Found" }, { status: 404 }),
      "POST https://api.github.com/graphql": () => Response.json({ data: { repository: null } }),
      "GET https://api.github.com/repos/octo/gone/actions/runs?per_page=30": () => Response.json({ message: "Bad credentials" }, { status: 401 }),
    });
    const e = await (await rpc(t.access_token, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_workflows", arguments: { owner: "octo", repo: "app" } } })).json<any>();
    expect(e.result.isError).toBe(true);
    expect(e.result.content[0].text).toContain("Not Found");
    expect((await rpc(t.access_token, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_runs", arguments: { owner: "octo", repo: "gone" } } })).status).toBe(401);
  });

  it("rejects the bearer token on /api only when invalid", async () => {
    const { t } = await tokens();
    expect((await call("/api/r/octo/app/runs", { headers: { Authorization: "Bearer junk" } })).status).toBe(401);
    mockGitHub({ "GET https://api.github.com/user": () => Response.json({ login: "octo", id: 7 }) });
    expect((await call("/api/me", { headers: { Authorization: `Bearer ${t.access_token}` } })).status).toBe(200);
  });
});
