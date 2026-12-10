import { describe, expect, it } from "vitest";
import { seal, unseal } from "../session";
import { testEnv } from "./helpers";

const data = { tok: "t", exp: 1, uid: 2, login: "octo" };

describe("seal/unseal", () => {
  it("round-trips", async () => {
    expect(await unseal(testEnv, await seal(testEnv, data, "s"), "s")).toEqual(data);
  });

  it("uses a fresh IV per seal", async () => {
    expect(await seal(testEnv, data, "s")).not.toBe(await seal(testEnv, data, "s"));
  });

  it("rejects a tampered ciphertext", async () => {
    const v = await seal(testEnv, data, "s");
    const i = v.indexOf(".") + 5;
    expect(await unseal(testEnv, v.slice(0, i) + (v[i] === "A" ? "B" : "A") + v.slice(i + 1), "s")).toBeNull();
  });

  it("rejects another cookie's value (AAD = cookie name)", async () => {
    expect(await unseal(testEnv, await seal(testEnv, data, "s"), "oauth")).toBeNull();
  });

  it("rejects truncated and malformed values", async () => {
    const v = await seal(testEnv, data, "s");
    for (const bad of [v.slice(0, -4), v.split(".")[0], `${v.split(".")[0]}.`, "", undefined, "!!!.???"]) expect(await unseal(testEnv, bad, "s")).toBeNull();
  });

  it.each([
    ["missing", "", /SESSION_KEY is not set/],
    ["16-byte", btoa("x".repeat(16)), /32 bytes/],
    ["non-base64", "not base64!", /32 bytes/],
  ])("throws a clear error for a %s SESSION_KEY", async (_, SESSION_KEY, msg) => {
    const env = { ...testEnv, SESSION_KEY };
    await expect(seal(env, data, "s")).rejects.toThrow(msg);
    await expect(unseal(env, "a.b", "s")).rejects.toThrow(msg);
  });
});
