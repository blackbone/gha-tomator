import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { authed as get, mockGitHub } from "./helpers";
import { decodeEtag, encodeEtag } from "../etag";

const API = "https://api.github.com";
const RUN = `${API}/repos/octo/repo/actions/runs/9`;
const owner = (login: string, type: "User" | "Organization", id: number) => ({ login, type, id, avatar_url: `https://avatars.githubusercontent.com/u/${id}` });

describe("installations", () => {
  it("maps personal and org installations", async () => {
    mockGitHub({
      [`GET ${API}/user/installations?per_page=100`]: () =>
        Response.json({
          total_count: 2,
          installations: [
            { id: 1, account: owner("octo", "User", 10), repository_selection: "all", html_url: "h1", app_id: 5 },
            { id: 2, account: owner("acme", "Organization", 20), repository_selection: "selected", html_url: "h2", permissions: {} },
          ],
        }),
    });
    expect(await (await get("/api/installations")).json()).toEqual({
      total: 2,
      installations: [
        { id: 1, account: owner("octo", "User", 10), repository_selection: "all", html_url: "h1" },
        { id: 2, account: owner("acme", "Organization", 20), repository_selection: "selected", html_url: "h2" },
      ],
    });
  });

  it("maps installation repos with their owner login", async () => {
    const repo = (name: string, login: string) => ({ id: name.length, name, full_name: `${login}/${name}`, owner: { login, type: "x" }, private: true, permissions: { push: true }, default_branch: "main", pushed_at: "t", archived: false, size: 1 });
    const calls = mockGitHub({
      [`GET ${API}/user/installations/2/repositories?per_page=30&page=2`]: () => Response.json({ total_count: 2, repositories: [repo("app", "acme"), repo("dots", "octo")] }),
    });
    const res = await get("/api/installations/2/repos?page=2");
    expect(calls).toHaveLength(1);
    expect(await res.json()).toEqual({
      total: 2,
      repos: [
        { id: 3, name: "app", full_name: "acme/app", owner: "acme", private: true, permissions: { push: true }, default_branch: "main", pushed_at: "t", archived: false },
        { id: 4, name: "dots", full_name: "octo/dots", owner: "octo", private: true, permissions: { push: true }, default_branch: "main", pushed_at: "t", archived: false },
      ],
    });
  });
});

describe("GET /runs/:id", () => {
  it("merges run, jobs and artifacts", async () => {
    mockGitHub({
      [`GET ${RUN}`]: () => Response.json({ id: 9, name: "CI", status: "completed", conclusion: "success", actor: { login: "octo" }, head_commit: { message: "m", author: { name: "O" } } }),
      [`GET ${RUN}/jobs?per_page=100&filter=latest`]: () =>
        Response.json({ jobs: [{ id: 1, name: "build", status: "completed", conclusion: "success", labels: ["ubuntu-latest"], steps: [{ number: 1, name: "s", status: "completed", conclusion: "success", started_at: "a", completed_at: "b", extra: 1 }] }] }),
      [`GET ${RUN}/artifacts?per_page=100`]: () => Response.json({ artifacts: [{ id: 3, name: "result", size_in_bytes: 10, expired: false, expires_at: "e", created_at: "c", archive_download_url: "x" }] }),
    });
    const body: any = await (await get("/api/r/octo/repo/runs/9")).json();
    expect(body.run).toMatchObject({ id: 9, name: "CI", conclusion: "success", actor: "octo", head_commit: { message: "m", author: "O" }, referenced_workflows: [] });
    expect(body.jobs).toEqual([{ id: 1, name: "build", status: "completed", conclusion: "success", labels: ["ubuntu-latest"], workflow_sha: null, steps: [{ number: 1, name: "s", status: "completed", conclusion: "success", started_at: "a", completed_at: "b" }] }]);
    expect(body.artifacts).toEqual([{ id: 3, name: "result", size_in_bytes: 10, expired: false, expires_at: "e", created_at: "c" }]);
  });
});

describe("GET /runs/:id composite ETag", () => {
  const PARTS = [RUN, `${RUN}/jobs?per_page=100&filter=latest`, `${RUN}/artifacts?per_page=100`];
  const BODIES = [{ id: 9 }, { jobs: [] }, { artifacts: [] }];
  /** Each part has a current upstream ETag (null: none); a matching If-None-Match gets 304. `fail` replaces single parts. */
  const mock = (tags: (string | null)[], fail: Record<number, () => Response> = {}) =>
    mockGitHub(Object.fromEntries(PARTS.map((u, i) => [`GET ${u}`, (r: Request) => {
      if (fail[i]) return fail[i]();
      const etag = tags[i];
      if (!etag) return Response.json(BODIES[i]);
      return r.headers.get("if-none-match") === etag ? new Response(null, { status: 304, headers: { etag } }) : Response.json(BODIES[i], { headers: { etag } });
    }])));
  const run = (inm?: string) => get("/api/r/octo/repo/runs/9", { headers: inm ? { "If-None-Match": inm } : {} });
  const sent = (calls: Request[]) => calls.map((r) => [r.url, r.headers.get("if-none-match")]);
  const TAGS = ['"r1"', '"j1"', '"a1"'];

  it("answers 304 with the same composite when every part is unchanged", async () => {
    mock(TAGS);
    const first = await run();
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(decodeEtag(etag, 3)).toEqual(TAGS);

    const calls = mock(TAGS);
    const r = await run(etag);
    expect(r.status).toBe(304);
    expect(r.headers.get("etag")).toBe(etag);
    expect(sent(calls)).toEqual(PARTS.map((u, i) => [u, TAGS[i]]));
  });

  it("answers 200 with a new composite when one part changed, refetching only the unchanged parts", async () => {
    const calls = mock(['"r1"', '"j2"', '"a1"']);
    const r = await run(encodeEtag(TAGS));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ run: { id: 9 }, jobs: [], artifacts: [] });
    expect(decodeEtag(r.headers.get("etag")!, 3)).toEqual(['"r1"', '"j2"', '"a1"']);
    expect(sent(calls).slice(3)).toEqual([[PARTS[0], null], [PARTS[2], null]]);
  });

  it("maps an upstream 404 without refetching the unchanged parts", async () => {
    const calls = mock(TAGS, { 1: () => Response.json({ message: "Not Found" }, { status: 404 }) });
    const r = await run(encodeEtag(TAGS));
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "github", status: 404, message: "Not Found" });
    expect(calls).toHaveLength(3);
  });

  it("maps a rate-limited part to 429 with Retry-After", async () => {
    const calls = mock(TAGS, { 1: () => Response.json({ message: "secondary rate limit" }, { status: 403, headers: { "retry-after": "30" } }) });
    const r = await run(encodeEtag(TAGS));
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
    expect(calls).toHaveLength(3);
  });

  it("answers 200 without an ETag when a part has no upstream ETag", async () => {
    mock(['"r1"', null, '"a1"']);
    const r = await run();
    expect(r.status).toBe(200);
    expect(r.headers.get("etag")).toBeNull();
  });

  describe("with X-Gk-Patch", () => {
    const patch = (inm?: string) => get("/api/r/octo/repo/runs/9", { headers: { "X-Gk-Patch": "1", ...(inm && { "If-None-Match": inm }) } });

    it("answers a mixed 200/304 with only the changed parts and refetches nothing", async () => {
      const calls = mock(['"r1"', '"j2"', '"a1"']);
      const r = await patch(encodeEtag(TAGS));
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ jobs: [] });
      expect(decodeEtag(r.headers.get("etag")!, 3)).toEqual(['"r1"', '"j2"', '"a1"']);
      expect(calls).toHaveLength(3); // the full reply spends 5: see the test above
    });

    it("answers 304 when every part is unchanged", async () => {
      const calls = mock(TAGS);
      const r = await patch(encodeEtag(TAGS));
      expect(r.status).toBe(304);
      expect(calls).toHaveLength(3);
    });

    it("answers a full RunDetail on a cold cache (no If-None-Match)", async () => {
      const calls = mock(TAGS);
      const r = await patch();
      expect(await r.json()).toEqual({ run: expect.objectContaining({ id: 9 }), jobs: [], artifacts: [] });
      expect(decodeEtag(r.headers.get("etag")!, 3)).toEqual(TAGS);
      expect(calls).toHaveLength(3);
    });

    it("answers a full RunDetail when the If-None-Match is not a composite it can use", async () => {
      mock(TAGS);
      expect(await (await patch('"junk"')).json()).toEqual({ run: expect.objectContaining({ id: 9 }), jobs: [], artifacts: [] });
    });

    it("keeps the previous upstream ETag of a 304 part that GitHub sent without one", async () => {
      mock(['"r2"', '"j1"', '"a1"'], { 1: () => new Response(null, { status: 304 }) });
      const r = await patch(encodeEtag(TAGS));
      expect(await r.json()).toEqual({ run: expect.objectContaining({ id: 9 }) });
      expect(decodeEtag(r.headers.get("etag")!, 3)).toEqual(['"r2"', '"j1"', '"a1"']);
    });

    it("maps a rate-limited part to 429 like the full reply", async () => {
      const calls = mock(TAGS, { 0: () => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "retry-after": "5" } }) });
      const r = await patch(encodeEtag(TAGS));
      expect(r.status).toBe(429);
      expect(r.headers.get("retry-after")).toBe("5");
      expect(calls).toHaveLength(3);
    });

    it("ignores other header values", async () => {
      const calls = mock(['"r1"', '"j2"', '"a1"']);
      const r = await get("/api/r/octo/repo/runs/9", { headers: { "X-Gk-Patch": "0", "If-None-Match": encodeEtag(TAGS)! } });
      expect(await r.json()).toMatchObject({ run: { id: 9 }, jobs: [], artifacts: [] });
      expect(calls).toHaveLength(5);
    });
  });

  it("treats a garbage If-None-Match as none", async () => {
    const calls = mock(TAGS);
    for (const inm of ['"junk"', `"${btoa(JSON.stringify(['"a\nb"', '"x"', '"y"']))}"`]) expect((await run(inm)).status).toBe(200);
    expect(calls.every((r) => !r.headers.has("if-none-match"))).toBe(true);
  });
});

describe("GET /runs/:id/result", () => {
  const SIGNED = "https://pipelines.actions.githubusercontent.com/zip?sig=s";
  const ARTS = `GET ${RUN}/artifacts?name=result`;
  const ZIP = `GET ${API}/repos/octo/repo/actions/artifacts/3/zip`;
  /** Happy-path routes for a live `result` artifact; `extra` replaces single routes. */
  const mock = (zip: Uint8Array, extra: Parameters<typeof mockGitHub>[0] = {}) =>
    mockGitHub({
      [ARTS]: () => Response.json({ artifacts: [{ id: 3, name: "result", expired: false }] }),
      [ZIP]: () => new Response(null, { status: 302, headers: { location: SIGNED } }),
      [`GET ${SIGNED}`]: () => new Response(zip),
      ...extra,
    });
  const result = async () => (await get("/api/r/octo/repo/runs/9/result")).json();

  it("follows the redirect manually, downloads without Authorization and parses result.json", async () => {
    const calls = mock(zipSync({ "result.json": strToU8('{"ok":true,"n":1}') }));
    expect(await result()).toEqual({ result: { ok: true, n: 1 } });
    const [, zip, blob] = calls;
    expect(zip!.redirect).toBe("manual");
    expect(zip!.headers.get("Authorization")).toMatch(/^Bearer /);
    expect(blob!.url).toBe(SIGNED);
    expect(blob!.headers.get("Authorization")).toBeNull();
  });

  it("reads the newest live result artifact when a re-run added another", async () => {
    const calls = mock(zipSync({ "result.json": strToU8('{"attempt":2}') }), {
      [ARTS]: () => Response.json({ artifacts: [{ id: 2, name: "result", expired: false }, { id: 3, name: "result", expired: false }, { id: 4, name: "other", expired: false }, { id: 5, name: "result", expired: true }] }),
    });
    expect(await result()).toEqual({ result: { attempt: 2 } });
    expect(calls[1]!.url).toBe(`${API}/repos/octo/repo/actions/artifacts/3/zip`);
  });

  it("with since, ignores result artifacts of earlier attempts", async () => {
    const arts = [{ id: 2, name: "result", expired: false, created_at: "2026-12-13T01:30:00Z" }, { id: 3, name: "result", expired: false, created_at: "2026-12-13T02:30:00Z" }];
    const calls = mock(zipSync({ "result.json": strToU8('{"attempt":2}') }), { [ARTS]: () => Response.json({ artifacts: arts }) });
    expect(await (await get("/api/r/octo/repo/runs/9/result?since=2026-12-13T02:00:00Z")).json()).toEqual({ result: { attempt: 2 } });
    expect(calls[1]!.url).toBe(`${API}/repos/octo/repo/actions/artifacts/3/zip`);
  });

  it("with since, answers null when the attempt uploaded no result (an earlier attempt did)", async () => {
    const calls = mock(new Uint8Array(), { [ARTS]: () => Response.json({ artifacts: [{ id: 2, name: "result", expired: false, created_at: "2026-12-13T01:30:00Z" }] }) });
    expect(await (await get("/api/r/octo/repo/runs/9/result?since=2026-12-13T02:00:00Z")).json()).toEqual({ result: null });
    expect(calls).toHaveLength(1);
  });

  it("rejects result.json over 64 KB", async () => {
    mock(zipSync({ "result.json": strToU8(JSON.stringify({ s: "x".repeat(65_536) })) }));
    expect(await result()).toEqual({ result: null, error: "result.json missing or > 64 KB" });
  });

  it("accepts result.json of exactly 64 KB", async () => {
    const json = JSON.stringify({ s: "" });
    const s = "x".repeat(65_536 - json.length);
    mock(zipSync({ "result.json": strToU8(JSON.stringify({ s })) }));
    expect(await result()).toEqual({ result: { s } });
  });

  it("reports a zip without result.json", async () => {
    mock(zipSync({ "other.json": strToU8("{}") }));
    expect(await result()).toEqual({ result: null, error: "result.json missing or > 64 KB" });
  });

  it("rejects an artifact over 1 MB", async () => {
    mock(zipSync({ "result.json": new Uint8Array(1_000_001) }, { level: 0 }));
    expect(await result()).toEqual({ result: null, error: "result artifact too large" });
  });

  it("passes GitHub's status through when the zip request has no Location", async () => {
    mock(new Uint8Array(), { [ZIP]: () => new Response(null, { status: 410 }) });
    expect((await get("/api/r/octo/repo/runs/9/result")).status).toBe(410);
  });

  it("502 when the signed-URL download fails", async () => {
    mock(new Uint8Array(), { [`GET ${SIGNED}`]: () => new Response(null, { status: 403 }) });
    const res = await get("/api/r/octo/repo/runs/9/result");
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ message: "artifact download 403" });
  });

  it("rejects non-JSON", async () => {
    mock(zipSync({ "result.json": strToU8("not json") }));
    expect(await result()).toEqual({ result: null, error: "result.json is not JSON" });
  });

  it("null without a live result artifact", async () => {
    const calls = mock(new Uint8Array(), { [ARTS]: () => Response.json({ artifacts: [{ id: 3, name: "result", expired: true }] }) });
    expect(await result()).toEqual({ result: null });
    expect(calls).toHaveLength(1);
  });
});

describe("GET /file", () => {
  it.each(["../secrets", ".github/../../x", "a//..//b"])("rejects %s without calling GitHub", async (path) => {
    const calls = mockGitHub({});
    const res = await get(`/api/r/octo/repo/file?path=${encodeURIComponent(path)}`);
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("decodes a file", async () => {
    mockGitHub({ [`GET ${API}/repos/octo/repo/contents/.github/workflows/a.yml?ref=ci`]: () => Response.json({ type: "file", path: ".github/workflows/a.yml", sha: "s", content: btoa("on: push\n").replace(/(.{4})/g, "$1\n") }) });
    expect(await (await get("/api/r/octo/repo/file?path=.github/workflows/a.yml&ref=ci")).json()).toEqual({ path: ".github/workflows/a.yml", sha: "s", text: "on: push\n" });
  });
});

describe("GET /workflows", () => {
  it("sets dispatchable from the file text", async () => {
    const files: Record<string, string> = {
      "string.yml": "on: workflow_dispatch\njobs: {}\n",
      "list.yml": "on: [push, workflow_dispatch]\n",
      "map.yml": "on:\n  workflow_dispatch:\n    inputs:\n      x: { type: string }\n",
      "push.yml": "on: push\n",
      "broken.yml": "on: [\n",
    };
    const path = (f: string) => `.github/workflows/${f}`;
    mockGitHub({
      [`GET ${API}/repos/octo/repo/actions/workflows?per_page=100`]: () =>
        Response.json({ workflows: [...Object.keys(files), "missing.yml"].map((f, id) => ({ id, name: f, path: path(f), state: "active", html_url: "h" })) }),
      [`POST ${API}/graphql`]: () =>
        Response.json({ data: { repository: { defaultBranchRef: { name: "main" }, object: { entries: Object.entries(files).map(([f, text]) => ({ path: path(f), object: { text } })) } } } }),
    });
    const body: any = await (await get("/api/r/octo/repo/workflows")).json();
    expect(body.default_branch).toBe("main");
    expect(Object.fromEntries(body.workflows.map((w: any) => [w.name, w.dispatchable]))).toEqual({
      "string.yml": true, "list.yml": true, "map.yml": true, "push.yml": false, "broken.yml": false, "missing.yml": false,
    });
  });
});
