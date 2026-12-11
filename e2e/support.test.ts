import { describe, expect, it } from "vitest";
import { totp } from "./support";

describe("totp", () => {
  // RFC 6238 appendix B, SHA-1 secret "12345678901234567890", last 6 of the 8 digits
  it.each([[59, "287082"], [1111111109, "081804"], [2000000000, "279037"]])("at %i s → %s", (t, code) => {
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", t * 1000)).toBe(code);
  });
});
