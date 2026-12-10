import { describe, expect, it } from "vitest";
import { unseal } from "../session";
import type { Session } from "../env";
import { call, cookieValue, CSRF, mockGitHub, ORIGIN, refuse, sessionCookie, setCookie, testEnv, TOKEN } from "./helpers";

// Independent of the production encoder, so a broken b64u cannot pass this test.
const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function login(back = "/r/octo/repo") {
  const res = await call(`/auth/login?back=${encodeURIComponent(back)}`);
  const line = setCookie(res, "__Host-oauth");
  return { res, line, cookie: `__Host-oauth=${cookieValue(line)}`, url: new URL(res.headers.get("location")!) };
}

describe("/auth/login", () => {
  it("sets the sealed oauth cookie and redirects to GitHub with PKCE S256, state and our callback", async () => {
    const { res, line, url } = await login();
    expect(res.status).toBe(302);
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/Secure/);
    expect(line).toMatch(/SameSite=Lax/);
    expect(line).toMatch(/Max-Age=600/);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    const q = url.searchParams;
    expect(q.get("client_id")).toBe("test-client-id");
    expect(q.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(q.get("code_challenge_method")).toBe("S256");
    const saved = await unseal<{ state: string; verifier: string; back: string }>(testEnv, cookieValue(line), "oauth");
    expect(q.get("state")).toBe(saved!.state);
    expect(saved!.state.length).toBeGreaterThanOrEqual(32);
    expect(saved!.back).toBe("/r/octo/repo");
    expect(q.get("code_challenge")).toBe(b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(saved!.verifier))));
  });

  it("is rate limited by IP", async () => {
    const res = await call("/auth/login", {}, { RL_AUTH: refuse });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  });
});

describe("/auth/callback", () => {
  it("redirects a state mismatch to the sign-in error without calling GitHub", async () => {
    const calls = mockGitHub({});
    const { cookie } = await login();
    const res = await call("/auth/callback?code=c0de&state=forged", { headers: { Cookie: cookie } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?error=state&back=%2Fr%2Focto%2Frepo");
    expect(setCookie(res, "__Host-oauth")).toMatch(/Max-Age=0/);
    expect(calls).toHaveLength(0);
  });

  const TOKEN_URL = "POST https://github.com/login/oauth/access_token";
  const USER_URL = "GET https://api.github.com/user";
  const okToken = () => Response.json({ access_token: TOKEN });
  it.each<[string, string, Record<string, () => Response>, string]>([
    ["GitHub denial", "error=access_denied&state=$S", {}, "/?error=denied&back=%2Fr%2Focto%2Frepo"],
    ["a missing state (App install)", "code=c0de", {}, "/auth/login"],
    ["a non-2xx exchange", "code=c0de&state=$S", { [TOKEN_URL]: () => new Response("bad", { status: 500 }) }, "/?error=exchange&back=%2Fr%2Focto%2Frepo"],
    ["an exchange without access_token", "code=c0de&state=$S", { [TOKEN_URL]: () => Response.json({ error: "bad_verification_code" }) }, "/?error=exchange&back=%2Fr%2Focto%2Frepo"],
    ["a failing /user", "code=c0de&state=$S", { [TOKEN_URL]: okToken, [USER_URL]: () => new Response(null, { status: 502 }) }, "/?error=user&back=%2Fr%2Focto%2Frepo"],
  ])("redirects %s without setting a session", async (_, query, routes, location) => {
    mockGitHub(routes);
    const { cookie, url } = await login();
    const res = await call(`/auth/callback?${query.replace("$S", url.searchParams.get("state")!)}`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(location);
    expect(setCookie(res, "__Host-s")).toBeUndefined();
  });

  it("exchanges the code and keeps the token only inside the encrypted session cookie", async () => {
    const calls = mockGitHub({
      "POST https://github.com/login/oauth/access_token": () => Response.json({ access_token: TOKEN, expires_in: 28800, refresh_token: "ghr_refresh" }),
      "GET https://api.github.com/user": () => Response.json({ id: 42, login: "octo" }),
    });
    const { cookie, url } = await login();
    const res = await call(`/auth/callback?code=c0de&state=${url.searchParams.get("state")}`, { headers: { Cookie: cookie } });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/r/octo/repo");
    const exchange = (await calls[0]!.json()) as Record<string, string>;
    expect(exchange).toMatchObject({ client_id: "test-client-id", client_secret: "test-client-secret", code: "c0de", redirect_uri: `${ORIGIN}/auth/callback` });
    expect(exchange.code_verifier).toBeTruthy();
    expect(calls[1]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);

    const line = setCookie(res, "__Host-s");
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/Secure/);
    expect(line).toMatch(/Max-Age=28740/);
    expect(await res.text()).not.toContain(TOKEN);
    for (const [, v] of res.headers) {
      expect(v).not.toContain(TOKEN);
      expect(v).not.toContain("ghr_refresh");
    }
    expect(await unseal<Session>(testEnv, cookieValue(line), "s")).toMatchObject({ tok: TOKEN, uid: 42, login: "octo" });
  });
});

describe("/auth/logout", () => {
  it("refuses without the CSRF headers", async () => {
    const calls = mockGitHub({});
    const res = await call("/auth/logout", { method: "POST", headers: { Cookie: await sessionCookie() } });
    expect(res.status).toBe(403);
    expect(setCookie(res, "__Host-s")).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it.each([["no", undefined], ["an unreadable", "__Host-s=garbage.value"]])("signs out without revoking when there is %s session", async (_, Cookie) => {
    const calls = mockGitHub({});
    const res = await call("/auth/logout", { method: "POST", headers: Cookie ? { ...CSRF, Cookie } : CSRF });
    expect(res.status).toBe(204);
    expect(calls).toHaveLength(0);
  });

  it.each<[string, () => Response]>([
    ["throws", () => { throw new Error("network down"); }],
    ["returns 500", () => new Response(null, { status: 500 })],
  ])("still signs out when the revoke call %s", async (_, revoke) => {
    mockGitHub({ "DELETE https://api.github.com/applications/test-client-id/token": revoke });
    const res = await call("/auth/logout", { method: "POST", headers: { ...CSRF, Cookie: await sessionCookie() } });
    expect(res.status).toBe(204);
    expect(setCookie(res, "__Host-s")).toMatch(/Max-Age=0/);
  });

  it("clears the cookie and revokes the token", async () => {
    const calls = mockGitHub({ "DELETE https://api.github.com/applications/test-client-id/token": () => new Response(null, { status: 204 }) });
    const res = await call("/auth/logout", { method: "POST", headers: { ...CSRF, Cookie: await sessionCookie() } });
    expect(res.status).toBe(204);
    expect(setCookie(res, "__Host-s")).toMatch(/Max-Age=0/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get("authorization")).toBe(`Basic ${btoa("test-client-id:test-client-secret")}`);
    expect(await calls[0]!.json()).toEqual({ access_token: TOKEN });
  });
});
