import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { call, mockGitHub, ORIGIN, sessionCookie } from "./helpers";
import authMd from "../../public/auth.md?raw";

const INDEX = '<!doctype html><html lang="en"><head><meta charset="UTF-8" /><title>gha-tomator</title></head><body><div id="root"></div></body></html>';
const FIELDS = {
  instructions: expect.stringContaining("search API"),
  endpoint: `${ORIGIN}/.well-known/search?q={query}`,
  method: "GET",
  documentation: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/",
};

/** Static assets as the ASSETS binding serves them; search itself must never reach them or GitHub. */
const sealed = () => {
  const assets = {
    fetch: vi.fn(async (r: Request) => {
      if (new URL(r.url).pathname === "/auth.md") return new Response(authMd, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
      const headers = { "Content-Type": "text/html; charset=utf-8", ETag: '"spa"' };
      return r.headers.get("If-None-Match") === '"spa"' ? new Response(null, { status: 304, headers }) : new Response(r.method === "HEAD" ? null : INDEX, { headers });
    }),
  } as unknown as Fetcher;
  const calls = mockGitHub({});
  return { get: (path: string, headers: Record<string, string> = {}, method = "GET") => call(path, { method, headers }, { ASSETS: assets }), assets, calls };
};
const search = (q: string) => `/.well-known/search?q=${encodeURIComponent(q)}`;
const frontMatter = (md: string) => parse(md.split("---\n")[1]!);
const meta = (html: string) => Object.fromEntries([...html.matchAll(/<meta name="agent:(\w+)" content="([^"]*)">/g)].map(([, k, v]) => [k, v!.replaceAll("&#38;", "&")]));

describe("Search for Agents (spec A17)", () => {
  it("finds the homepage for `manual builds` and nothing for an unrelated query", async () => {
    const { get, assets, calls } = sealed();
    const res = await get(search("manual builds"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("accept-query")).toBeTruthy();
    const md = await res.text();
    expect(frontMatter(md).agent).toEqual(FIELDS);
    expect(md).toContain('\n# Search results for: "manual builds"\n');
    expect(md).toContain(`1. [gha-tomator](${ORIGIN}/)\n\n   Checks, manual builds and the CI graph`);

    const none = await (await get(search("kubernetes helm"))).text();
    expect(none).toContain("No public pages match");
    expect(none).not.toMatch(/^1\. /m);
    expect(assets.fetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("excerpts a title-only match from the section's opening", async () => {
    const md = await (await sealed().get(search("discover"))).text();
    expect(md).toContain(`[Discover the service](${ORIGIN}/auth.md)\n\n   Fetch protected resource metadata`);
  });

  it("answers q=about with 200 and Accept-Query", async () => {
    const res = await sealed().get(search("about"));
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-query")).toBe("text/plain");
    expect(await res.text()).toContain('# Search results for: "about"');
  });

  it("finds the API guide and the published Markdown guides", async () => {
    const { get } = sealed();
    expect(await (await get(search("X-Requested-With header"))).text()).toContain(`(${ORIGIN}/api/docs#api)`);
    expect(await (await get(search("How do I register a client?"))).text()).toContain(`(${ORIGIN}/auth.md)`);
    expect(await (await get(search("failed job log"))).text()).toContain(`(${ORIGIN}/.well-known/agent-skills/diagnose-workflow-run/SKILL.md)`);
  });

  it.each(["", "q=", "q=%20%0A%09"])("returns 400 with instructions for /.well-known/search?%s", async (query) => {
    const { get, assets } = sealed();
    const res = await get(`/.well-known/search?${query}`);
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("accept-query")).toBeNull();
    expect(await res.text()).toContain("`q`");
    expect(assets.fetch).not.toHaveBeenCalled();
  });

  it("renders Markdown and line breaks in q as inert single-line text", async () => {
    const md = await (await sealed().get(search('x" *b* [l](https://evil.test)\n# h\r\n<img src=x>'))).text();
    const heading = md.split("\n").find((line) => line.startsWith("# Search results for:"));
    expect(heading).toBe(String.raw`# Search results for: "x\" \*b\* \[l\]\(https://evil\.test\) \# h \<img src=x\>"`);
    expect(md).not.toMatch(/^# h/m);
  });

  it("gives identical results with and without a session and never lists private pages", async () => {
    const { get, calls } = sealed();
    const cookie = await sessionCookie();
    for (const q of ["sign in token", "runs logs repository", "oauth authorize code"]) {
      const anonymous = await (await get(search(q))).text();
      expect(await (await get(search(q), { Cookie: cookie, Authorization: "Bearer t" })).text()).toBe(anonymous);
      for (const [, url] of anonymous.matchAll(/^\d+\. \[[^\]]*\]\(([^)]+)\)/gm))
        expect([`${ORIGIN}/`, `${ORIGIN}/auth.md`, `${ORIGIN}/.well-known/agent-skills/diagnose-workflow-run/SKILL.md`, `${ORIGIN}/api/docs`]).toContain(url!.split("#")[0]);
    }
    expect(calls).toEqual([]);
  });
});

describe("search advertisement", () => {
  it("puts the same fields in the SPA head and the Markdown homepage", async () => {
    const { get } = sealed();
    const html = await get("/");
    expect(html.headers.get("content-type")).toMatch(/^text\/html/);
    expect(html.headers.get("vary")).toMatch(/accept/i);
    const fields = meta(await html.text());
    expect(fields).toEqual(FIELDS);

    const md = await (await get("/", { Accept: "text/markdown" })).text();
    expect(md).toMatch(/^---\nagent:\n/);
    expect(frontMatter(md).agent).toEqual(fields);
    expect(md).toContain("\n# gha-tomator\n");
  });

  it("passes an HTML 304 through with an empty body and Vary: Accept", async () => {
    const res = await sealed().get("/", { "If-None-Match": '"spa"' });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("vary")).toMatch(/accept/i);
  });

  it("answers HEAD for Markdown with no body and no validator", async () => {
    const res = await sealed().get("/", { Accept: "text/markdown", "If-None-Match": '"spa"' }, "HEAD");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("etag")).toBeNull();
    expect(await res.text()).toBe("");
  });

  it("advertises search in Worker HTML and merges it into published Markdown front matter", async () => {
    const { get } = sealed();
    expect(meta(await (await get("/api/docs")).text())).toEqual(FIELDS);

    const auth = await get("/auth.md");
    expect(auth.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const doc = await auth.text();
    expect(frontMatter(doc).agent).toEqual(FIELDS);
    expect(doc.endsWith(authMd)).toBe(true);

    const { skills } = await (await get("/.well-known/agent-skills/index.json")).json<{ skills: { url: string; digest: string }[] }>();
    const skill = await get(skills[0]!.url);
    const bytes = await skill.arrayBuffer();
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(skills[0]!.digest).toBe(`sha256:${hex}`);
    expect(frontMatter(new TextDecoder().decode(bytes))).toMatchObject({ name: "diagnose-workflow-run", description: expect.any(String), agent: FIELDS });
  });
});
