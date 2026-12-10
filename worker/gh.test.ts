import { describe, expect, it } from "vitest";
import type { Context } from "hono";
import type { HonoEnv } from "./env";
import { ghError, onGhError, withSsoPartial } from "./gh";

const SSO = "https://github.com/orgs/o/sso?authorization_request=x";
const ctx = { json: (body: unknown, status: number) => ({ body, status }) } as unknown as Context<HonoEnv>;

describe("SAML SSO passthrough", () => {
  it("ghError reads the authorize url and onGhError returns it as sso_url", async () => {
    const err = await ghError(new Response(JSON.stringify({ message: "Resource protected by organization SAML enforcement." }), { status: 403, headers: { "X-GitHub-SSO": `required; url=${SSO}` } }));
    expect(err.ssoUrl).toBe(SSO);
    expect(onGhError(err, ctx)).toEqual({ status: 403, body: { error: "github", status: 403, message: "Resource protected by organization SAML enforcement.", sso_url: SSO } });
  });
  it("onGhError omits sso_url without the header", async () => {
    const err = await ghError(new Response("{}", { status: 404 }));
    expect(err.ssoUrl).toBeUndefined();
    expect(onGhError(err, ctx)).toEqual({ status: 404, body: { error: "github", status: 404, message: "GitHub 404" } });
  });
  it("withSsoPartial adds org ids only to object bodies with partial results", () => {
    expect(withSsoPartial({ total: 1 }, "partial-results; organizations=1,2")).toEqual({ total: 1, sso_partial: ["1", "2"] });
    expect(withSsoPartial([1], "partial-results; organizations=1")).toEqual([1]);
    expect(withSsoPartial({ total: 1 }, null)).toEqual({ total: 1 });
  });
});
