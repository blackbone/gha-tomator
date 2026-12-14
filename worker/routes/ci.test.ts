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

type Call = { method: string; path: string; search: string; body: any };
type Reply = [number, unknown];
/** Stubs fetch with `handler(call)` → [status, json]; records every call. */
function stub(handler: (call: Call) => Reply | Promise<Reply>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const call = { method: init.method ?? "GET", path: u.pathname, search: u.search, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const [status, json] = await handler(call);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  });
  return calls;
}
const publish = (mode: "commit" | "pr", files = [{ path: ".github/workflows/a.yml", content: WF }], baseHead = HEAD) =>
  app.request("/r/o/r/publish", { method: "POST", body: JSON.stringify({ files, baseHead, mode, message: "Edit\n\nbody" }) }, {});
const gqlErr = (type: string | undefined, message: string): [number, unknown] => [200, { errors: [{ type, message }] }];
const commitOk: [number, unknown] = [200, { data: { createCommitOnBranch: { commit: { oid: "c", url: "u" } } } }];
const ciRef: [number, unknown] = [200, { object: { sha: HEAD } }];
const isRefList = (c: Call) => c.path === "/graphql" && /refs\(/.test(c.body.query);
const noRefs: Reply = [200, { data: { repository: { refs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } }];

afterEach(() => vi.unstubAllGlobals());

describe("POST /publish", () => {
  it("rejects duplicate paths before calling GitHub", async () => {
    const calls = stub(() => commitOk);
    const f = { path: ".github/workflows/a.yml", content: WF };
    expect((await publish("commit", [f, f])).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  const toBranch = (branch: string, files = [{ path: ".github/workflows/a.yml", content: WF }]) =>
    app.request("/r/o/r/publish", { method: "POST", body: JSON.stringify({ branch, files, baseHead: HEAD, mode: "commit", message: "Edit" }) }, {});
  const repoInfo = (c: Call): Reply | null => (c.path === "/repos/o/r" ? [200, { default_branch: "master" }] : null);

  it("commits to the default branch and release, nothing else", async () => {
    const calls = stub((c) => repoInfo(c) ?? commitOk);
    expect((await toBranch("master")).status).toBe(200);
    expect(calls.find((c) => c.path === "/graphql")!.body.variables.i).toMatchObject({ branch: { branchName: "master" }, expectedHeadOid: HEAD });
    expect((await toBranch("release")).status).toBe(200);
    const n = calls.length;
    const res = await toBranch("feature");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "branch not allowed" });
    expect(calls.slice(n).every((c) => c.path === "/repos/o/r")).toBe(true);
  });

  it("refuses ci-graph.json outside ci", async () => {
    stub((c) => repoInfo(c) ?? commitOk);
    const res = await toBranch("master", [{ path: ".github/ci-graph.json", content: "{}" }]);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "path not allowed" });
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
      if (isRefList(c)) return noRefs;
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

  it("PR: baseHead not on the ci HEAD → 409 stale, no ref created", async () => {
    const now = "c".repeat(40);
    const calls = stub(() => [200, { object: { sha: now } }]);
    const res = await publish("pr");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "stale", head: now });
    expect(calls).toHaveLength(1);
  });

  it("PR: a ruleset blocking the ci-edit ref passes through instead of 409 protected", async () => {
    stub((c) => (c.path.endsWith("/git/ref/heads/ci") ? ciRef : isRefList(c) ? noRefs : [422, { message: "Repository rule violations found" }]));
    const res = await publish("pr");
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "github", message: "Repository rule violations found" });
  });

  describe("PR retry", () => {
    const UID = 1;
    const MSG = "Edit\n\nbody";
    const OLD = "ci-edit/octo-20261210T090807";
    type Commit = { parent: string; message: string; author: number; date: string; files: { filename: string; status: string; sha: string | null }[] };
    /** In-memory GitHub: refs, commits and PRs of one repository. `lose(call)` applies the write, then answers 502 (accepted, response lost). */
    function github(head = HEAD, alg: "SHA-1" | "SHA-256" = "SHA-1") {
      const refs = new Map<string, string>();
      const commits = new Map<string, Commit>();
      const prs: { number: number; html_url: string; head: string; fork?: boolean }[] = [];
      const gh = { refs, commits, prs, ciHead: head, lose: (_: Call): boolean => false, deny: (_: Call): boolean | Promise<boolean> => false, calls: [] as Call[], seed, writes: () => gh.calls.filter((c) => c.method !== "GET" && !isRefList(c)) };
      /** A branch with one commit on `parent`, as an earlier publish would have left it. */
      async function seed(name: string, o: Partial<{ parent: string; content: string; author: number; message: string; pr: boolean | "fork" }> = {}) {
        const oid = `${commits.size + 1}`.padStart(head.length, "0");
        const sha = await blobSha(o.content ?? WF, alg);
        // one second per commit, in commit order
        commits.set(oid, { parent: o.parent ?? head, message: o.message ?? MSG, author: o.author ?? UID, date: new Date(Date.UTC(2026, 11, 10, 9, 0, commits.size)).toISOString(), files: [{ filename: ".github/workflows/a.yml", status: "modified", sha }] });
        refs.set(name, oid);
        if (o.pr) prs.push({ number: prs.length + 1, html_url: `pr${prs.length + 1}`, head: name, ...(o.pr === "fork" && { fork: true }) });
        return gh;
      }
      const reply = async (c: Call): Promise<Reply> => {
        if (c.path.endsWith("/git/ref/heads/ci")) return [200, { object: { sha: gh.ciHead } }];
        if (isRefList(c)) {
          const all = [...refs].filter(([n]) => n.includes(c.body.variables.q));
          const from = Number(c.body.variables.after ?? 0);
          const nodes = all.slice(from, from + 100).map(([name, oid]) => {
            const k = commits.get(oid);
            const open = prs.filter((p) => p.head === name);
            return {
              name,
              target: { oid, ...(k && { message: k.message, committedDate: k.date, parents: { nodes: [{ oid: k.parent }] }, author: { user: { databaseId: k.author } } }) },
              associatedPullRequests: { nodes: open.map((p) => ({ number: p.number, url: p.html_url, isCrossRepository: !!p.fork })) },
            };
          });
          return [200, { data: { repository: { refs: { pageInfo: { hasNextPage: from + 100 < all.length, endCursor: String(from + 100) }, nodes } } } }];
        }
        if (c.path.includes("/commits/")) {
          const k = commits.get(c.path.split("/").pop()!);
          return k ? [200, { parents: [{ sha: k.parent }], files: k.files }] : [404, { message: "Not Found" }];
        }
        if (c.path.endsWith("/git/refs")) {
          const name = c.body.ref.replace("refs/heads/", "");
          if (refs.has(name)) return [422, { message: "Reference already exists" }];
          refs.set(name, c.body.sha);
          return [201, {}];
        }
        if (c.path === "/graphql") {
          const i = c.body.variables.i;
          if (refs.get(i.branch.branchName) !== i.expectedHeadOid) return gqlErr("STALE_DATA", "Expected branch to point to another commit");
          await seed(i.branch.branchName, { parent: i.expectedHeadOid, content: atob(i.fileChanges.additions[0].contents), message: i.message.headline });
          return [200, { data: { createCommitOnBranch: { commit: { oid: refs.get(i.branch.branchName), url: "u" } } } }];
        }
        if (c.path.endsWith("/pulls") && c.method === "GET") return [200, prs.filter((p) => !p.fork && c.search.includes(`head=o:${p.head}`))];
        if (c.path.endsWith("/pulls")) {
          if (prs.some((p) => !p.fork && p.head === c.body.head)) return [422, { message: "Validation Failed", errors: [{ message: `A pull request already exists for o:${c.body.head}.` }] }];
          prs.push({ number: prs.length + 1, html_url: `pr${prs.length + 1}`, head: c.body.head });
          return [201, prs.at(-1)];
        }
        return [404, { message: "Not Found" }];
      };
      gh.calls = stub(async (c) => {
        if (await gh.deny(c)) return [403, { message: "Resource not accessible by integration" }];
        const lost = gh.lose(c);
        const res = await reply(c);
        return lost ? [502, { message: "Server Error" }] : res;
      });
      return gh;
    }
    const isCommit = (c: Call) => c.path === "/graphql" && !isRefList(c);
    const isRefCreate = (c: Call) => c.method === "POST" && c.path.endsWith("/git/refs");
    const isPrCreate = (c: Call) => c.method === "POST" && c.path.endsWith("/pulls");
    const pr = (head = HEAD) => publish("pr", undefined, head);

    it("first publish: one ref, one commit, one PR", async () => {
      const g = github();
      expect(await (await pr()).json()).toMatchObject({ mode: "pr", number: 1, url: "pr1" });
      expect(g.writes().map((c) => [isRefCreate(c), isCommit(c), isPrCreate(c)].indexOf(true))).toEqual([0, 1, 2]);
    });

    it("finds its PR behind 100 other branches of its own (second page), without a write", async () => {
      const g = github();
      for (let i = 0; i < 100; i++) await g.seed(`ci-edit/octo-20260101T${String(i).padStart(6, "0")}`, { parent: "e".repeat(40), pr: true });
      await g.seed(OLD, { pr: true });
      const res = await pr();
      expect(await res.json()).toEqual({ mode: "pr", url: "pr101", number: 101, branch: OLD });
      expect(g.calls.filter(isRefList).map((c) => c.body.variables.after)).toEqual([null, "100"]);
      expect(g.calls.filter((c) => c.path.includes("/commits/"))).toHaveLength(1);
      expect(g.writes()).toEqual([]);
    });

    it.each<[string, (c: Call) => boolean, number[]]>([
      // per retry: [refs created, commits, PRs opened]
      ["the branch was created", isRefCreate, [0, 1, 1]],
      ["the commit landed", isCommit, [0, 0, 1]],
      ["the PR was opened", isPrCreate, [0, 0, 0]],
    ])("lost response after %s: the retry resumes on the same branch, one PR, nothing deleted", async (_, step, expected) => {
      const g = github();
      g.lose = step;
      expect((await pr()).status).toBe(502);
      g.lose = () => false;
      const before = g.calls.length;
      const body = (await (await pr()).json()) as { branch: string; number: number };
      const retry = g.calls.slice(before);
      expect([isRefCreate, isCommit, isPrCreate].map((f) => retry.filter(f).length)).toEqual(expected);
      expect(g.calls.some((c) => c.method === "DELETE")).toBe(false);
      expect([...g.refs.keys()]).toEqual([body.branch]);
      expect(g.prs).toEqual([{ number: 1, html_url: "pr1", head: body.branch }]);
      expect(body.number).toBe(1);
    });

    it("concurrent retries after the commit open one PR and both answer with it", async () => {
      const g = await github().seed(OLD);
      const [a, b] = await Promise.all([pr(), pr()]);
      expect(await a.json()).toEqual({ mode: "pr", url: "pr1", number: 1, branch: OLD });
      expect(await b.json()).toEqual({ mode: "pr", url: "pr1", number: 1, branch: OLD });
      expect(g.prs).toHaveLength(1);
      expect(g.writes().every(isPrCreate)).toBe(true);
    });

    it("ignores look-alike branches and its name with someone else's commit: opens its own PR, touches none of them", async () => {
      const g = github();
      await g.seed("ci-edit/octopus-20261210T090807", { pr: true });
      await g.seed("ci-edit/octo-bar-20261210T090807", { pr: true });
      await g.seed("x/ci-edit/octo-20261210T090807", { pr: true });
      await g.seed(OLD, { author: 2, pr: true });
      const before = new Map(g.refs);
      const body = (await (await pr()).json()) as { branch: string; number: number };
      expect(body.number).toBe(5);
      expect(before.has(body.branch)).toBe(false);
      for (const [name, oid] of before) expect(g.refs.get(name)).toBe(oid);
      // only its own new tip is read back; none of the look-alikes
      expect(g.calls.filter((c) => c.path.includes("/commits/")).map((c) => c.path.split("/").pop())).toEqual([g.refs.get(body.branch)]);
    });

    it("concurrent retries on a branch that has no commit yet: one commit wins, one PR, neither answers stale", async () => {
      const g = github();
      g.refs.set(OLD, HEAD);
      const [a, b] = await Promise.all([pr(), pr()]);
      expect(await a.json()).toEqual({ mode: "pr", url: "pr1", number: 1, branch: OLD });
      expect(await b.json()).toEqual({ mode: "pr", url: "pr1", number: 1, branch: OLD });
      expect(g.calls.filter(isCommit)).toHaveLength(2);
      expect([...g.refs.keys()]).toEqual([OLD]);
      expect(g.prs).toHaveLength(1);
    });

    it("concurrent first publishes: each commits to its branch, the earliest commit gets the only PR, nothing is deleted", async () => {
      const g = github();
      const [a, b] = (await Promise.all([pr(), pr()].map(async (p) => (await p).json()))) as { branch: string; number: number }[];
      expect(g.refs.size).toBe(2);
      const first = [...g.refs].sort((x, y) => g.commits.get(x[1])!.date.localeCompare(g.commits.get(y[1])!.date))[0]![0];
      expect(a).toEqual({ mode: "pr", url: "pr1", number: 1, branch: first });
      expect(b).toEqual(a);
      expect(g.prs).toHaveLength(1);
      expect(g.calls.some((c) => c.method === "DELETE")).toBe(false);
    });

    it("the reused branch got another publish meanwhile: GitHub's error, not the ci stale answer, no PR", async () => {
      const g = github();
      g.refs.set(OLD, HEAD);
      let hit = false;
      g.deny = async (c) => {
        if (isCommit(c) && !hit) await g.seed(OLD, { content: WF + "# x\n" });
        hit ||= isCommit(c);
        return false;
      };
      const res = await pr();
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: "github", message: "Expected branch to point to another commit" });
      expect(g.prs).toEqual([]);
    });

    it("a fork's PR from a branch of the same name is not its own: opens its PR on the committed branch", async () => {
      const g = await github().seed(OLD, { pr: "fork" });
      expect(await (await pr()).json()).toEqual({ mode: "pr", url: "pr2", number: 2, branch: OLD });
      expect(g.writes().every(isPrCreate)).toBe(true);
    });

    it.each<[string, Parameters<ReturnType<typeof github>["seed"]>[1]]>([
      ["other content", { content: WF + "# x\n" }],
      ["another parent", { parent: "e".repeat(40) }],
      ["another title", { message: "Other" }],
    ])("opens a new PR when its open one has %s", async (_, o) => {
      const g = await github().seed(OLD, { ...o, pr: true });
      const body = (await (await pr()).json()) as { branch: string; number: number };
      expect(body.number).toBe(2);
      expect(body.branch).not.toBe(OLD);
      expect(g.prs).toHaveLength(2);
    });

    it("rights lost after the commit: GitHub's 403, no write repeated; one PR once they are back", async () => {
      const g = await github().seed(OLD);
      g.deny = isPrCreate;
      const res = await pr();
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "github", message: "Resource not accessible by integration" });
      g.deny = (c) => c.method === "GET" || isRefList(c);
      expect((await pr()).status).toBe(403);
      expect(g.writes().every(isPrCreate)).toBe(true);
      expect(g.prs).toEqual([]);
      g.deny = () => false;
      expect(await (await pr()).json()).toEqual({ mode: "pr", url: "pr1", number: 1, branch: OLD });
      expect([...g.refs.keys()]).toEqual([OLD]);
    });

    it("ci moved after the commit: 409 stale, the earlier branch is neither reused nor deleted", async () => {
      const g = await github().seed(OLD);
      g.ciHead = "c".repeat(40);
      const res = await pr();
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "stale", head: g.ciHead });
      expect(g.calls).toHaveLength(1);
    });

    it("a commit that fails for good leaves the branch; the retry reuses it", async () => {
      const g = github();
      g.deny = isCommit;
      expect((await pr()).status).toBe(403);
      expect(g.calls.some((c) => c.method === "DELETE" || isPrCreate(c))).toBe(false);
      g.deny = () => false;
      const body = (await (await pr()).json()) as { branch: string };
      expect([...g.refs.keys()]).toEqual([body.branch]);
      expect(g.prs).toHaveLength(1);
    });

    it("accepts the -2 collision suffix as its own branch", async () => {
      const g = await github().seed(`${OLD}-2`, { pr: true });
      expect(await (await pr()).json()).toMatchObject({ number: 1, branch: `${OLD}-2` });
      expect(g.writes()).toEqual([]);
    });

    it("SHA-256 repository: returns the PR it already opened; a SHA-1 blob id is not a match", async () => {
      const H256 = "a".repeat(64);
      const g = await github(H256, "SHA-256").seed(OLD, { pr: true });
      expect(await (await pr(H256)).json()).toEqual({ mode: "pr", url: "pr1", number: 1, branch: OLD });
      expect(g.writes()).toEqual([]);
      const f = g.commits.get(g.refs.get(OLD)!)!.files[0]!;
      f.sha = (await blobSha(WF)) + "0".repeat(24);
      expect(await (await pr(H256)).json()).toMatchObject({ number: 2 });
    });
  });
});

describe("POST /ci-branch", () => {
  const create = () => app.request("/r/o/r/ci-branch", { method: "POST" }, {});
  const git = (refs: Reply) => (c: Call): Reply => (c.path.endsWith("/git/trees") ? [201, { sha: "t" }] : c.path.endsWith("/git/commits") ? [201, { sha: "k" }] : refs);

  it("creates a placeholder tree, a root commit and refs/heads/ci", async () => {
    const calls = stub(git([201, {}]));
    const res = await create();
    expect(res.status).toBe(200);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /repos/o/r/git/trees", "POST /repos/o/r/git/commits", "POST /repos/o/r/git/refs"]);
    expect(calls[0]!.body).toEqual({ tree: [{ path: ".github/workflows/.gitkeep", mode: "100644", type: "blob", content: "" }] });
    expect(calls[1]!.body).toMatchObject({ tree: "t", parents: [] });
    expect(calls[2]!.body).toEqual({ ref: "refs/heads/ci", sha: "k" });
  });

  it("an existing ci ref is success", async () => {
    stub(git([422, { message: "Reference already exists" }]));
    expect((await create()).status).toBe(200);
  });

  it("passes GitHub's 403 through", async () => {
    stub(() => [403, { message: "Resource not accessible by integration" }]);
    expect((await create()).status).toBe(403);
  });
});
