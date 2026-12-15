import { describe, expect, it } from "vitest";
import { SIGN_IN_ERRORS } from "../../../shared/auth";
import { loginHref, signInErrorText } from "@shared/signIn";

describe("signInErrorText", () => {
  it("is null without an error", () => expect(signInErrorText(null)).toBeNull());
  it.each(SIGN_IN_ERRORS)("has a specific message for %s", (c) => expect(signInErrorText(c)).not.toBe(signInErrorText("nope")));
  it("distinguishes codes", () => expect(new Set(SIGN_IN_ERRORS.map(signInErrorText)).size).toBe(SIGN_IN_ERRORS.length));
  it("does not trip over prototype keys", () => expect(signInErrorText("toString")).toBe(signInErrorText("nope")));
  it("falls back for unknown codes", () => expect(signInErrorText("nope")).toMatch(/Sign-in failed/));
});

describe("loginHref", () => {
  it("returns to the current page", () => expect(loginHref({ pathname: "/o/r/actions", search: "?b=1" })).toBe("/auth/login?back=%2Fo%2Fr%2Factions%3Fb%3D1"));
  it("on the error screen returns to the saved page", () => expect(loginHref({ pathname: "/", search: "?error=state&back=%2Fo%2Fr" })).toBe("/auth/login?back=%2Fo%2Fr"));
  it("on the error screen drops an unsafe back", () => expect(loginHref({ pathname: "/", search: "?error=state&back=%2F%2Fevil" })).toBe("/auth/login?back=%2F"));
});
