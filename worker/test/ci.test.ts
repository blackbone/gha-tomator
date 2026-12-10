import { describe, expect, it } from "vitest";
import { authed, mockGitHub } from "./helpers";

const HEAD = "a".repeat(40);
// 409 stale/protected shapes are covered in worker/routes/ci.test.ts.
const publish = (files: { path: string; content: string | null }[]) =>
  authed("/api/r/octo/repo/publish", { method: "POST", body: JSON.stringify({ files, baseHead: HEAD, mode: "commit", message: "Edit" }) });
const wf = (content: string | null, path = ".github/workflows/a.yml") => [{ path, content }];
const job = (id: string, needs: string) => `  ${id}:\n    needs: ${needs}\n    runs-on: x\n    steps:\n      - run: echo\n`;

describe("POST /publish", () => {
  it.each([".github/workflows/../../src/x.yml", "src/a.yml", ".github/workflows/sub/a.yml", ".github/workflows/a.sh", ".github/dependabot.yml"])("400 on %s, GitHub not called", async (path) => {
    const calls = mockGitHub({});
    const res = await publish(wf("jobs:\n  a: {}\n", path));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "path not allowed" });
    expect(calls).toHaveLength(0);
  });

  it("422 on a needs cycle", async () => {
    const calls = mockGitHub({});
    const res = await publish(wf(`on: push\njobs:\n${job("a", "b")}${job("b", "[a]")}`));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "invalid", message: expect.stringContaining("cycle") });
    expect(calls).toHaveLength(0);
  });

  it("400 on a disallowed path before validating any content", async () => {
    const calls = mockGitHub({});
    const res = await publish([...wf("not: [valid"), ...wf("on: push\n", "src/a.yml")]);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "path not allowed" });
    expect(calls).toHaveLength(0);
  });

  it("deletions skip validation and reach the commit", async () => {
    const calls = mockGitHub({ [`POST https://api.github.com/graphql`]: () => Response.json({ data: { createCommitOnBranch: { commit: { oid: "c", url: "u" } } } }) });
    const res = await publish(wf(null));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: "commit", oid: "c", url: "u" });
    expect(calls).toHaveLength(1);
  });
});
