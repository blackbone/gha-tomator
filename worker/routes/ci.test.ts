import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { onGhError } from "../gh";
import { blobSha } from "../publish";
import { ci } from "./ci";

const HEAD = "a".repeat(40);
const WF = "on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: echo\n";
const app = new Hono<HonoEnv>()
  .use((c, next) => (c.set("session", { tok: "t", exp: 0, uid: 1, login: "octo" }), next()))
  .route("/r/:o/:r", ci)
  .onError(onGhError);

type Call = { method: string; path: string; body: any };
/** Stubs fetch with `handler(call)` → [status, json]; records every call. */
function stub(handler: (call: Call) => [number, unknown]) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const call = { method: init.method ?? "GET", path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const [status, json] = handler(call);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  });
  return calls;
}
const publish = (mode: "commit" | "pr", files = [{ path: ".github/workflows/a.yml", content: WF }], baseHead = HEAD) =>
  app.request("/r/o/r/publish", { method: "POST", body: JSON.stringify({ files, baseHead, mode, message: "Edit\n\nbody" }) }, {});
const gqlErr = (type: string | undefined, message: string): [number, unknown] => [200, { errors: [{ type, message }] }];
const commitOk: [number, unknown] = [200, { data: { createCommitOnBranch: { commit: { oid: "c", url: "u" } } } }];
const ciRef: [number, unknown] = [200, { object: { sha: HEAD } }];
const isPullList = (c: Call) => c.path === "/graphql" && /pullRequests/.test(c.body.query);
const pulls = (nodes: unknown[]): [number, unknown] => [200, { data: { repository: { pullRequests: { nodes } } } }];
const noPulls = pulls([]);

afterEach(() => vi.unstubAllGlobals());

describe("POST /publish", () => {
  it("rejects duplicate paths before calling GitHub", async () => {
    const calls = stub(() => commitOk);
    const f = { path: ".github/workflows/a.yml", content: WF };
    expect((await publish("commit", [f, f])).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("commits to ci with expectedHeadOid = baseHead", async () => {
    const calls = stub(() => commitOk);
    const res = await publish("commit");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: "commit", oid: "c", url: "u" });
    expect(calls[0]!.body.variables.i).toMatchObject({ branch: { branchName: "ci" }, expectedHeadOid: HEAD });
  });

  it("stale → 409 with the current ci HEAD", async () => {
    const now = "b".repeat(40);
    stub((c) => (c.path === "/graphql" ? gqlErr(undefined, `Expected branch to point to "${HEAD}" but it did not. Pull and try again.`) : [200, { object: { sha: now } }]));
    const res = await publish("commit");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "stale", head: now });
  });

  it("protected → 409 with GitHub's message in commit mode", async () => {
    stub(() => gqlErr("UNPROCESSABLE", "Repository rule violations found"));
    const res = await publish("commit");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "protected", message: "Repository rule violations found" });
  });

  it("GraphQL FORBIDDEN → 403 with GitHub's reason", async () => {
    stub(() => gqlErr("FORBIDDEN", "Resource not accessible by integration"));
    const res = await publish("commit");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ message: "Resource not accessible by integration" });
  });

  it("PR: retries a taken branch name once with a suffix", async () => {
    let refs = 0;
    const calls = stub((c) => {
      if (c.path.endsWith("/git/ref/heads/ci")) return ciRef;
      if (isPullList(c)) return noPulls;
      if (c.path.endsWith("/git/refs")) return ++refs === 1 ? [422, { message: "Reference already exists" }] : [201, {}];
      if (c.path === "/graphql") return commitOk;
      return [201, { html_url: "pr", number: 7 }];
    });
    const res = await publish("pr");
    expect(res.status).toBe(200);
    const created = calls.filter((c) => c.path.endsWith("/git/refs")).map((c) => c.body.ref);
    expect(created[1]).toBe(`${created[0]}-2`);
    const body = (await res.json()) as { branch: string; number: number };
    expect(`refs/heads/${body.branch}`).toBe(created[1]);
    expect(body.number).toBe(7);
    expect(calls.find((c) => c.method === "POST" && c.path.endsWith("/pulls"))!.body).toMatchObject({ head: body.branch, base: "ci", title: "Edit", body: "body" });
  });

  it("PR: deletes the created ref when the commit fails", async () => {
    const calls = stub((c) => {
      if (c.path.endsWith("/git/ref/heads/ci")) return ciRef;
      if (isPullList(c)) return noPulls;
      if (c.path === "/graphql") return gqlErr(undefined, "Something went wrong");
      return [c.method === "DELETE" ? 204 : 201, {}];
    });
    const res = await publish("pr");
    expect(res.status).toBe(422);
    const ref = calls.find((c) => c.path.endsWith("/git/refs"))!.body.ref.replace("refs/heads/", "");
    expect(calls.some((c) => c.method === "DELETE" && c.path.endsWith(`/git/refs/heads/${ref}`))).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/pulls"))).toBe(false);
  });

  it("PR: baseHead not on the ci HEAD → 409 stale, no ref created", async () => {
    const now = "c".repeat(40);
    const calls = stub(() => [200, { object: { sha: now } }]);
    const res = await publish("pr");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "stale", head: now });
    expect(calls).toHaveLength(1);
  });

  it("PR: a ruleset blocking the ci-edit ref passes through instead of 409 protected", async () => {
    stub((c) => (c.path.endsWith("/git/ref/heads/ci") ? ciRef : isPullList(c) ? noPulls : [422, { message: "Repository rule violations found" }]));
    const res = await publish("pr");
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "github", message: "Repository rule violations found" });
  });

  describe("PR retry after a lost response", () => {
    const pull = (headRefName: string, title = "Edit", isCrossRepository = false) => ({ number: 9, url: "pr9", title, headRefName, headRefOid: "d".repeat(40), isCrossRepository });
    const prior = async (parent = HEAD, content = WF, alg: "SHA-1" | "SHA-256" = "SHA-1") => ({
      parents: [{ sha: parent }],
      files: [{ filename: ".github/workflows/a.yml", status: "modified", sha: await blobSha(content, alg) }],
    });
    const retry = async (open: unknown[], commit: unknown, head = HEAD) => {
      const calls = stub((c) => {
        if (c.path.endsWith("/git/ref/heads/ci")) return [200, { object: { sha: head } }];
        if (isPullList(c)) return pulls(open);
        if (c.path.includes("/commits/")) return [200, commit];
        if (c.path === "/graphql") return commitOk;
        return [201, { html_url: "new", number: 10 }];
      });
      const res = await publish("pr", undefined, head);
      return { calls, res, created: calls.some((c) => c.path.endsWith("/git/refs")) };
    };

    it("returns the PR it already opened instead of a duplicate", async () => {
      const { res, created, calls } = await retry([pull("ci-edit/octo-20261210T090807")], await prior());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ mode: "pr", url: "pr9", number: 9, branch: "ci-edit/octo-20261210T090807" });
      expect(created).toBe(false);
      expect(calls.find((c) => isPullList(c))!.body.variables).toEqual({ o: "o", r: "r" });
    });

    it.each([
      ["other content", () => prior(HEAD, WF + "# x\n")],
      ["other parent", () => prior("e".repeat(40))],
    ])("opens a new PR when the open one has %s", async (_, commit) => {
      const { res, created } = await retry([pull("ci-edit/octo-20261210T090807")], await commit());
      expect(await res.json()).toMatchObject({ number: 10 });
      expect(created).toBe(true);
    });

    describe("in a SHA-256 repository", () => {
      const H256 = "a".repeat(64);
      it("returns the PR it already opened without creating a ref, commit or PR", async () => {
        const { res, calls } = await retry([pull("ci-edit/octo-20261210T090807")], await prior(H256, WF, "SHA-256"), H256);
        expect(await res.json()).toEqual({ mode: "pr", url: "pr9", number: 9, branch: "ci-edit/octo-20261210T090807" });
        expect(calls.filter((c) => c.method !== "GET" && !isPullList(c))).toEqual([]);
      });
      it.each([
        ["other content", () => prior(H256, WF + "# x\n", "SHA-256")],
        ["other parent", () => prior("e".repeat(64), WF, "SHA-256")],
        ["a SHA-1 id for the same content", () => prior(H256, WF, "SHA-1").then((p) => ({ ...p, files: p.files.map((f) => ({ ...f, sha: f.sha + "0".repeat(24) })) }))],
      ])("opens a new PR when the open one has %s", async (_, commit) => {
        const { res, created } = await retry([pull("ci-edit/octo-20261210T090807")], await commit(), H256);
        expect(await res.json()).toMatchObject({ number: 10 });
        expect(created).toBe(true);
      });
    });

    it("ignores other users' branches and other titles without fetching their commits", async () => {
      const { calls, created } = await retry(
        [pull("ci-edit/octopus-20261210T090807"), pull("ci-edit/octo-bar-20261210T090807"), pull("ci-edit/octo-20261210T090807", "Other")],
        await prior(),
      );
      expect(calls.some((c) => c.path.includes("/commits/"))).toBe(false);
      expect(created).toBe(true);
    });

    it("ignores PRs from forks", async () => {
      const { calls, created } = await retry([pull("ci-edit/octo-20261210T090807", "Edit", true)], await prior());
      expect(calls.some((c) => c.path.includes("/commits/"))).toBe(false);
      expect(created).toBe(true);
    });

    it("accepts the -2 collision suffix as its own branch", async () => {
      const { res, created } = await retry([pull("ci-edit/octo-20261210T090807-2")], await prior());
      expect(await res.json()).toMatchObject({ number: 9, branch: "ci-edit/octo-20261210T090807-2" });
      expect(created).toBe(false);
    });
  });
});
