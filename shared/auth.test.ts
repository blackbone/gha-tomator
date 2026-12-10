import { describe, expect, it } from "vitest";
import { safeBack, signInErrorUrl } from "./auth";

describe("safeBack", () => {
  it("keeps same-origin paths", () => expect(safeBack("/o/r/actions?x=1")).toBe("/o/r/actions?x=1"));
  it.each([undefined, null, "", "https://evil.test", "//evil.test", "/\\evil.test", "/\t/evil.test", "/\n/evil.test", "/x\x7f", "o/r"])("falls back to / for %s", (b) => expect(safeBack(b)).toBe("/"));
});

describe("signInErrorUrl", () => {
  it("omits back for the root", () => expect(signInErrorUrl("denied", "/")).toBe("/?error=denied"));
  it("keeps a safe back", () => expect(signInErrorUrl("state", "/o/r/actions")).toBe("/?error=state&back=%2Fo%2Fr%2Factions"));
  it("drops an unsafe back", () => expect(signInErrorUrl("user", "//evil.test")).toBe("/?error=user"));
});
