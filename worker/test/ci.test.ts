import { describe, expect, it } from "vitest";
import { call, CSRF, mockGitHub, sessionCookie } from "./helpers";

const HEAD = "a".repeat(40);
const GQL = "POST https://api.github.com/graphql";
const publish = async (files: { path: string; content: string | null }[], mode: "commit" | "pr" = "commit") =>
  call("/api/r/octo/repo/publish", {
    method: "POST",
    headers: { ...CSRF, "Content-Type": "application/json", Cookie: await sessionCookie() },
    body: JSON.stringify({ files, baseHead: HEAD, mode, message: "Edit" }),
  });
const wf = (content: string | null, path = ".github/workflows/a.yml") => [{ path, content }];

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
    const res = await publish(wf("jobs:\n  a: { needs: b }\n  b: { needs: [a] }\n"));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "invalid", message: expect.stringContaining("cycle") });
    expect(calls).toHaveLength(0);
  });

  it("409 stale with the current ci HEAD", async () => {
    const now = "b".repeat(40);
    mockGitHub({
      [GQL]: () => Response.json({ errors: [{ message: `Expected branch to point to "${HEAD}" but it did not. Pull and try again.` }] }),
      "GET https://api.github.com/repos/octo/repo/git/ref/heads/ci": () => Response.json({ object: { sha: now } }),
    });
    const res = await publish(wf("jobs:\n  a: {}\n"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "stale", message: "ci has moved since you loaded it.", head: now });
  });

  it("409 protected with GitHub's message", async () => {
    mockGitHub({ [GQL]: () => Response.json({ errors: [{ type: "UNPROCESSABLE", message: "Repository rule violations found" }] }) });
    const res = await publish(wf(null));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "protected", message: "Repository rule violations found" });
  });
});
