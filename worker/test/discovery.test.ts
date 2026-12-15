import { describe, expect, it, vi } from "vitest";
import app from "../index";
import { call, mockGitHub, ORIGIN, testEnv } from "./helpers";

const RELS = ["service-desc", "service-doc", "status"] as const;
type Link = { href: string; type: string };
type Entry = { anchor: string } & Record<(typeof RELS)[number], Link[]>;

/** No asset fallback and no outbound requests may serve discovery. */
const sealed = () => {
  const assets = { fetch: vi.fn(async () => new Response("spa")) } as unknown as Fetcher;
  const calls = mockGitHub({});
  return { get: (url: string, init?: RequestInit) => call(new URL(url).pathname, init, { ASSETS: assets }), assets, calls };
};

describe("API discovery (spec A16)", () => {
  it("serves the ARD manifest and its public resources before the SPA fallback", async () => {
    const { get, assets, calls } = sealed();
    const res = await get(`${ORIGIN}/.well-known/ai-catalog.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const catalog = await res.json<{ entries: { url: string; representativeQueries: string[] }[] }>();
    expect(catalog).toMatchObject({
      specVersion: "1.0",
      host: { identifier: ORIGIN, displayName: "gha-tomator" },
      entries: [
        { type: "application/mcp-server-card+json", url: `${ORIGIN}/.well-known/mcp/server-card.json` },
        { type: "application/vnd.oai.openapi+json", url: `${ORIGIN}/api/openapi.json` },
        { type: "application/agent-skills+md", url: `${ORIGIN}/.well-known/agent-skills/diagnose-workflow-run/SKILL.md` },
      ],
    });
    for (const entry of catalog.entries) {
      expect(entry).toMatchObject({ identifier: /^urn:air:gk\.test:[\w-]+:[\w-]+$/, displayName: expect.stringMatching(/\S/) });
      expect(entry).not.toHaveProperty("data");
      expect(entry.representativeQueries.length).toBeGreaterThanOrEqual(2);
      expect((await get(entry.url)).status).toBe(200);
    }
    expect(assets.fetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("catalogs /api and /mcp and every link resolves signed out", async () => {
    const { get, assets, calls } = sealed();
    const res = await get(`${ORIGIN}/.well-known/api-catalog`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe('application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"');
    const { linkset } = await res.json<{ linkset: Entry[] }>();
    expect(linkset.map((e) => e.anchor)).toEqual([`${ORIGIN}/api`, `${ORIGIN}/mcp`]);

    for (const entry of linkset)
      for (const rel of RELS) {
        expect(Array.isArray(entry[rel]) && entry[rel].length).toBeTruthy();
        for (const link of entry[rel]) {
          expect(new URL(link.href).origin).toBe(ORIGIN);
          const r = await get(link.href);
          expect(r.status, link.href).toBe(200);
          expect(r.headers.get("content-type")!.split(";")[0]).toBe(link.type);
          const text = await r.text();
          if (rel === "status") expect(JSON.parse(text)).toEqual({ status: "ok" });
          if (rel === "service-doc") for (const s of ["Authorization: Bearer", `${ORIGIN}/mcp`, `${ORIGIN}/auth/login`, "X-Requested-With: gha-tomator", `${ORIGIN}/.well-known/oauth-protected-resource/mcp`]) expect(text).toContain(s);
          if (rel === "service-desc") {
            const doc = JSON.parse(text);
            expect(doc.openapi).toBe("3.1.0");
            expect(doc.servers).toEqual([{ url: ORIGIN }]);
            expect(doc.paths["/mcp"].post.security).toEqual([{ oauth: ["mcp"] }]);
            expect(doc.security).toEqual([{ session: [] }, { oauth: ["mcp"] }]);
            expect(Object.keys(doc.components.securitySchemes.oauth.flows.authorizationCode.scopes)).toEqual(["mcp"]);
            expect(doc.components.securitySchemes.session).toMatchObject({ type: "apiKey", in: "cookie", name: "__Host-s" });
            expect(doc.components.securitySchemes.oauth.flows.authorizationCode.tokenUrl).toBe(`${ORIGIN}/oauth/token`);
            expect(doc.paths["/api/r/{owner}/{repo}/dispatch"].post.requestBody.content["application/json"].schema.required).toEqual(["workflow", "ref", "inputs"]);
          }
        }
      }
    expect(assets.fetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("builds anchors and links from the request origin", async () => {
    const res = await app.request("http://localhost:8787/.well-known/api-catalog", {}, testEnv);
    const { linkset } = await res.json<{ linkset: Entry[] }>();
    expect(linkset.map((e) => e.anchor)).toEqual(["http://localhost:8787/api", "http://localhost:8787/mcp"]);
    expect(linkset.flatMap((e) => RELS.flatMap((r) => e[r].map((l) => new URL(l.href).origin)))).toEqual(Array(6).fill("http://localhost:8787"));
    const doc = await (await app.request("http://localhost:8787/api/openapi.json", {}, testEnv)).json<any>();
    expect(doc.components.securitySchemes.session.name).toBe("s");
  });

  it("answers HEAD with the api-catalog Link and allows cross-origin reads", async () => {
    const { get } = sealed();
    const head = await get(`${ORIGIN}/.well-known/api-catalog`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("link")).toBe(`<${ORIGIN}/.well-known/api-catalog>; rel="api-catalog"`);
    expect(head.headers.get("access-control-allow-origin")).toBe("*");
    expect((await get(`${ORIGIN}/api/openapi.json`, { headers: { Origin: "https://other.example" } })).headers.get("access-control-allow-origin")).toBe("*");
  });

  it("keeps existing operations behind authentication", async () => {
    const { get } = sealed();
    const me = await get(`${ORIGIN}/api/me`);
    expect(me.status).toBe(401);
    expect(me.headers.get("access-control-allow-origin")).toBeNull();
    const rpc = await get(`${ORIGIN}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) });
    expect(rpc.status).toBe(401);
    expect((await get(`${ORIGIN}/.well-known/oauth-authorization-server`)).status).toBe(200);
  });

  it("documents exactly the Worker's /api and /mcp operations", async () => {
    const doc = await (await call("/api/openapi.json")).json<{ paths: Record<string, Record<string, unknown>> }>();
    const norm = (p: string) => p.replace(/:\w+(\{[^}]*\})?/g, "{}").replace(/\{\w+\}/g, "{}").replace(/\/$/, "");
    const documented = Object.entries(doc.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${norm(p)}`));
    const PUBLIC = ["/api/openapi.json", "/api/docs", "/api/health"];
    const served = app.routes
      .filter((r) => ["GET", "POST"].includes(r.method) && /^\/(api|mcp)/.test(r.path) && !r.path.endsWith("*") && !PUBLIC.includes(r.path))
      .map((r) => `${r.method} ${norm(r.path)}`);
    expect(new Set(documented)).toEqual(new Set(served));
  });
});
