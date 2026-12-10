import { describe, expect, it } from "vitest";
import { authed } from "./authed";
import { mockGitHub } from "./helpers";

const HEAD = "a".repeat(40);
// 409 stale/protected shapes are covered in worker/routes/ci.test.ts.
const publish = (files: { path: string; content: string | null }[]) =>
  authed("/api/r/octo/repo/publish", { method: "POST", body: JSON.stringify({ files, baseHead: HEAD, mode: "commit", message: "Edit" }) });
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
});
