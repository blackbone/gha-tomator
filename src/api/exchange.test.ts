import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, resetEtags } from "./client";
import type { RunDetail } from "./types";

// The Worker needs the Workers type lib, which cannot share this DOM program: load it untyped (its own program checks it).
const WORKER = "../../worker/";
const { default: app } = await import(/* @vite-ignore */ `${WORKER}index`);
const { seal } = await import(/* @vite-ignore */ `${WORKER}session`);

// One exchange end to end: the SPA's api() → the Worker app → a fake GitHub that honours If-None-Match.
const env = { SESSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))) };
const GH = "https://api.github.com/repos/octo/repo/actions/runs/9";
const PATH = "/api/r/octo/repo/runs/9";

let gh: Record<string, unknown>;
let ghGets: string[];
const tag = (url: string) => `"${btoa(JSON.stringify(gh[url]))}"`;

beforeEach(async () => {
  resetEtags();
  ghGets = [];
  gh = {
    [GH]: { id: 9, run_attempt: 1, status: "completed", conclusion: "success" },
    [`${GH}/jobs?per_page=100&filter=latest`]: { jobs: [{ id: 1, name: "build", status: "completed", steps: [] }] },
    [`${GH}/artifacts?per_page=100`]: { artifacts: [{ id: 3, name: "result", size_in_bytes: 1, expired: false }] },
  };
  const cookie = `s=${await seal(env, { tok: "t", exp: Date.now() / 1000 + 3600, uid: 1, login: "u" }, "s")}`;
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    if (input.startsWith("/")) return app.request(input, { ...init, headers: { ...(init.headers as object), cookie } }, env);
    const h = new Headers(init.headers);
    ghGets.push(input);
    if (!(input in gh)) return new Response("{}", { status: 404 });
    return h.get("if-none-match") === tag(input) ? new Response(null, { status: 304, headers: { etag: tag(input) } }) : Response.json(gh[input], { headers: { etag: tag(input) } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const load = (patch = true) => api<RunDetail>(PATH, { patch });

describe("run detail over client + Worker", () => {
  it("cold cache: one full reply, 3 GitHub GETs", async () => {
    const d = await load();
    expect(d.run.run_attempt).toBe(1);
    expect(d.jobs).toHaveLength(1);
    expect(d.artifacts).toHaveLength(1);
    expect(ghGets).toHaveLength(3);
  });

  it("304/304/304: the held body, 3 GitHub GETs", async () => {
    const first = await load();
    ghGets = [];
    expect(await load()).toBe(first);
    expect(ghGets).toHaveLength(3);
  });

  it("200/304/304 re-run: the new attempt merged over the held parts, 3 GETs instead of 5", async () => {
    await load();
    gh[GH] = { id: 9, run_attempt: 2, status: "queued", conclusion: null };
    ghGets = [];
    const d = await load();
    expect(d.run).toMatchObject({ run_attempt: 2, status: "queued" });
    expect(d.jobs).toHaveLength(1);
    expect(d.artifacts).toHaveLength(1);
    expect(ghGets).toHaveLength(3);

    // The merged body is stored under the new composite ETag: the next poll is a full 304.
    ghGets = [];
    expect((await load()).run.run_attempt).toBe(2);
    expect(ghGets).toHaveLength(3);
  });

  it("artifacts uploaded during the run show up without refetching run and jobs", async () => {
    await load();
    gh[`${GH}/artifacts?per_page=100`] = { artifacts: [{ id: 3, name: "result" }, { id: 4, name: "logs" }] };
    expect((await load()).artifacts.map((a) => a.id)).toEqual([3, 4]);
  });

  it("without patch a mixed reply refetches the unchanged parts (5 GETs) and gives the same body", async () => {
    await load(false);
    gh[GH] = { id: 9, run_attempt: 2, status: "queued", conclusion: null };
    ghGets = [];
    const d = await load(false);
    expect(d.run.run_attempt).toBe(2);
    expect(d.jobs).toHaveLength(1);
    expect(ghGets).toHaveLength(5);
  });

  it("an emptied store (another user, 401) falls back to a full reply", async () => {
    await load();
    resetEtags();
    ghGets = [];
    expect((await load()).jobs).toHaveLength(1);
    expect(ghGets).toHaveLength(3);
  });
});
