import { describe, expect, it } from "vitest";
import { ApiError, errorText } from "./client";
import { parseSso } from "./sso";

describe("parseSso", () => {
  it("reads the authorize url of a required header", () => {
    expect(parseSso("required; url=https://github.com/orgs/octo-org/sso?authorization_request=AZSCKtL4U8yX1H3sCQIVnVgmjmon5fWxks5YrqhJgah0b2tlbl9pZM4EuMz4")).toEqual({
      url: "https://github.com/orgs/octo-org/sso?authorization_request=AZSCKtL4U8yX1H3sCQIVnVgmjmon5fWxks5YrqhJgah0b2tlbl9pZM4EuMz4",
    });
  });
  it("reads organization ids of partial results", () => {
    expect(parseSso("partial-results; organizations=1,2")).toEqual({ orgs: ["1", "2"] });
  });
  it("returns nothing when the header is absent", () => {
    expect(parseSso(null)).toEqual({});
    expect(parseSso(undefined)).toEqual({});
  });
});

describe("errorText", () => {
  it("explains an SSO error and exposes its url", () => {
    const e = new ApiError(403, { error: "github", status: 403, message: "Resource protected by organization SAML enforcement.", sso_url: "https://github.com/orgs/o/sso?x=1" });
    expect(e.ssoUrl).toBe("https://github.com/orgs/o/sso?x=1");
    expect(errorText(e)).toBe("This organization requires SAML SSO: authorize your token");
  });
  it("keeps the plain 403 text without SSO", () => {
    expect(errorText(new ApiError(403, { message: "nope" }))).toBe("Forbidden: nope");
  });
});
