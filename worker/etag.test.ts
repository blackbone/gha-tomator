import { describe, expect, it } from "vitest";
import { decodeEtag, encodeEtag } from "./etag";

describe("composite etag", () => {
  const parts = ['W/"a1"', '"b2"', 'W/"c3"'];

  it("round trips", () => {
    const e = encodeEtag(parts)!;
    expect(e).toMatch(/^"[^"]+"$/);
    expect(decodeEtag(e, 3)).toEqual(parts);
    expect(decodeEtag(`W/${e}`, 3)).toEqual(parts);
  });

  it("treats garbage as no etag", () => {
    for (const h of [undefined, "", "*", '"abc"', 'W/"a1"', '"!!"', `"${btoa("{}")}"`, `"${btoa('["x"]')}"`, `"${btoa("[1,2,3]")}"`, `"${btoa(JSON.stringify(['"a\nb"', '"x"', '"y"']))}"`, `"${btoa(JSON.stringify(["a", "b", "c"]))}"`]) expect(decodeEtag(h, 3)).toBeUndefined();
    expect(decodeEtag(encodeEtag(parts), 2)).toBeUndefined();
  });

  it("is bounded to 1 KB", () => {
    expect(encodeEtag(["x".repeat(800)])).toBeUndefined();
    expect(encodeEtag(["x".repeat(700)])!.length).toBeLessThanOrEqual(1024);
    expect(decodeEtag(`"${"A".repeat(1100)}"`, 1)).toBeUndefined();
  });

  it("needs every part's etag", () => expect(encodeEtag(['"a"', null])).toBeUndefined());
});
