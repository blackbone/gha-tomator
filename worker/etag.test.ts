import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { HonoEnv } from "./env";
import { decodeEtag, encodeEtag } from "./etag";
import { onGhError } from "./gh";
import { repo } from "./routes/read";

describe("composite etag", () => {
  const parts = ['W/"a1"', '"b2"', 'W/"c3"'];

  it("round trips", () => {
    const e = encodeEtag(parts)!;
    expect(e).toMatch(/^"[^"]+"$/);
    expect(decodeEtag(e, 3)).toEqual(parts);
    expect(decodeEtag(`W/${e}`, 3)).toEqual(parts);
  });

  it("treats garbage as no etag", () => {
    for (const h of [undefined, "", "*", '"abc"', 'W/"a1"', '"!!"', `"${btoa("{}")}"`, `"${btoa('["x"]')}"`, `"${btoa("[1,2,3]")}"`]) expect(decodeEtag(h, 3)).toBeUndefined();
    expect(decodeEtag(encodeEtag(parts), 2)).toBeUndefined();
  });

  it("is bounded to 1 KB", () => {
    expect(encodeEtag(["x".repeat(800)])).toBeUndefined();
    expect(encodeEtag(["x".repeat(700)])!.length).toBeLessThanOrEqual(1024);
    expect(decodeEtag(`"${"A".repeat(1100)}"`, 1)).toBeUndefined();
  });

  it("needs every part's etag", () => expect(encodeEtag(['"a"', null])).toBeUndefined());
});

describe("GET /runs/:id", () => {
  const app = new Hono<HonoEnv>()
    .use((c, next) => (c.set("session", { tok: "t", exp: 0, uid: 1, login: "u" }), next()))
    .route("/r/:o/:r", repo);
  app.onError(onGhError);
  const base = "https://api.github.com/repos/o/r/actions/runs/7";
  const body: Record<string, unknown> = { [base]: { id: 7 }, [`${base}/jobs?per_page=100&filter=latest`]: { jobs: [] }, [`${base}/artifacts?per_page=100`]: { artifacts: [] } };
  const urls = Object.keys(body);

  /**
   * GitHub stub: each URL has a current ETag (null: none); a matching If-None-Match gets 304. `fail` overrides single URLs.
   * Records the If-None-Match sent per call.
   */
  function stub(tags: (string | null)[], fail: Record<string, () => Response> = {}) {
    const calls: [string, string | null][] = [];
    vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
      const inm = new Headers(init.headers).get("if-none-match");
      calls.push([u, inm]);
      if (fail[u]) return fail[u]();
      const etag = tags[urls.indexOf(u)];
      if (!etag) return Response.json(body[u]);
      return inm === etag ? new Response(null, { status: 304, headers: { etag } }) : Response.json(body[u], { headers: { etag } });
    });
    return calls;
  }
  const get = (inm?: string) => app.request("/r/o/r/runs/7", { headers: inm ? { "If-None-Match": inm } : {} });
  afterEach(() => vi.unstubAllGlobals());

  it("returns 304 with the same composite when every part is unchanged", async () => {
    const tags = ['"r1"', '"j1"', '"a1"'];
    stub(tags);
    const first = await get();
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(decodeEtag(etag, 3)).toEqual(tags);

    const calls = stub(tags);
    const r = await get(etag);
    expect(r.status).toBe(304);
    expect(r.headers.get("etag")).toBe(etag);
    expect(calls).toEqual(urls.map((u, i) => [u, tags[i]]));
  });

  it("returns 200 with a new composite when one part changed", async () => {
    const etag = encodeEtag(['"r1"', '"j1"', '"a1"'])!;
    const calls = stub(['"r1"', '"j2"', '"a1"']);
    const r = await get(etag);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ run: { id: 7 }, jobs: [], artifacts: [] });
    expect(decodeEtag(r.headers.get("etag")!, 3)).toEqual(['"r1"', '"j2"', '"a1"']);
    // unchanged parts are refetched without If-None-Match; the changed part's 200 is reused
    expect(calls.slice(3)).toEqual([[urls[0], null], [urls[2], null]]);
  });

  it("maps an upstream error under a composite If-None-Match without refetching the unchanged parts", async () => {
    const tags = ['"r1"', '"j1"', '"a1"'];
    const calls = stub(tags, { [urls[1]!]: () => Response.json({ message: "Not Found" }, { status: 404 }) });
    const r = await get(encodeEtag(tags));
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "github", status: 404, message: "Not Found" });
    expect(calls).toHaveLength(3);
  });

  it("maps a rate-limited part to 429 with Retry-After", async () => {
    const tags = ['"r1"', '"j1"', '"a1"'];
    const calls = stub(tags, { [urls[1]!]: () => Response.json({ message: "secondary rate limit" }, { status: 403, headers: { "retry-after": "30" } }) });
    const r = await get(encodeEtag(tags));
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
    expect(calls).toHaveLength(3);
  });

  it("answers 200 without an ETag when a part has no upstream ETag", async () => {
    stub(['"r1"', null, '"a1"']);
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.headers.get("etag")).toBeNull();
  });

  it("ignores a garbage If-None-Match", async () => {
    const calls = stub(['"r1"', '"j1"', '"a1"']);
    expect((await get('"junk"')).status).toBe(200);
    expect(calls.every(([, inm]) => inm === null)).toBe(true);
  });
});
