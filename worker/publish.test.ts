import { describe, expect, it } from "vitest";
import { GhError } from "./gh";
import { b64, blobSha, buildCiTree, classifyPublishError, type CiTreeRepo, isSamePublish, prBranchName, prBranchRe, serverValidate, validatePaths } from "./publish";
import { PublishBody } from "../shared/schemas";

describe("validatePaths", () => {
  it("allows workflows and the layout file", () => {
    expect(validatePaths([".github/workflows/ci.yml", ".github/workflows/a-b.c_d.yaml", ".github/ci-graph.json"])).toBeNull();
  });
  it.each([".github/workflows/sub/x.yml", ".github/workflows/x.json", "README.md", ".github/workflows/../x.yml", ".github/ci-graph.json.bak", "x/.github/workflows/a.yml"])("rejects %s", (p) => {
    expect(validatePaths([p])).toMatch(/only/);
  });
  it("rejects duplicate paths", () => {
    expect(validatePaths([".github/workflows/a.yml", ".github/workflows/a.yml"])).toMatch(/duplicate/);
  });
});

describe("PublishBody", () => {
  it("rejects a null baseHead", () => {
    expect(PublishBody.safeParse({ files: [{ path: ".github/ci-graph.json", content: "{}" }], baseHead: null, mode: "commit", message: "m" }).success).toBe(false);
  });
});

describe("serverValidate", () => {
  const P = ".github/workflows/a.yml";
  const job = (id: string, needs?: string) => `  ${id}:\n${needs ? `    needs: ${needs}\n` : ""}    runs-on: x\n    steps:\n      - run: echo\n`;
  const wf = (...jobs: string[]) => `on: push\njobs:\n${jobs.join("")}`;
  it("accepts a valid DAG", async () => {
    expect(await serverValidate(P, wf(job("a"), job("b", "a"), job("c", "[a, b]")))).toBeNull();
  });
  it("rejects a cycle", async () => {
    expect(await serverValidate(P, wf(job("a", "b"), job("b", "a")))).toBe(`${P}: needs cycle: a → b → a`);
  });
  it("rejects unknown needs", async () => {
    expect(await serverValidate(P, wf(job("a", "nope")))).toBe(`${P}: job a: needs unknown job nope`);
  });
  it("rejects bad YAML and missing jobs", async () => {
    expect(await serverValidate(P, "jobs: [\n")).toMatch(/^\.github/);
    expect(await serverValidate(P, "on: push\n")).toMatch(/jobs/);
    expect(await serverValidate(P, "on: push\njobs:\n  - a\n")).toMatch(/jobs/);
  });
  it("rejects schema errors with the line", async () => {
    expect(await serverValidate(P, "on: push\njobs:\n  a:\n    runs-on: {x: 1}\n    steps:\n      - run: echo\n")).toMatch(/^\.github\/workflows\/a\.yml:4: /);
    expect(await serverValidate(P, "jobs:\n  a: {}\n")).toMatch(/^\.github\/workflows\/a\.yml:\d+: /);
  });
  it("rejects alias bombs instead of throwing", async () => {
    const yaml = `x: &a [1, 2]\ny: [${Array(120).fill("*a").join(", ")}]\n${wf(job("a"))}`;
    expect(await serverValidate(P, yaml)).toMatch(/alias/i);
  });
  it("checks JSON for the layout file", async () => {
    expect(await serverValidate(".github/ci-graph.json", '{"a":1}')).toBeNull();
    expect(await serverValidate(".github/ci-graph.json", "{bad")).toMatch(/invalid JSON/);
  });
});

describe("prBranchName", () => {
  it("formats ci-edit/<login>-<UTC timestamp>", () => {
    expect(prBranchName("octo-cat", new Date("2026-12-10T09:08:07.654Z"))).toBe("ci-edit/octo-cat-20261210T090807");
  });
});

describe("prBranchRe", () => {
  it("matches only the login's own branch names", () => {
    const re = prBranchRe("octo");
    expect(re.test(prBranchName("octo", new Date()))).toBe(true);
    expect(re.test("ci-edit/octo-20261210T090807-2")).toBe(true);
    expect(re.test("ci-edit/octo-bar-20261210T090807")).toBe(false);
    expect(re.test("ci-edit/octo-20261210T090807-3")).toBe(false);
    expect(re.test("x/ci-edit/octo-20261210T090807")).toBe(false);
  });
});

describe("blobSha", () => {
  // Reference ids from `git hash-object --stdin` in repositories with --object-format=sha1 / sha256.
  const multi = "on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n";
  it.each([
    ["", "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813"],
    ["name: ✓ сборка\n", "9e7c35eaf357824e002adb136dfc157da568d9cb", "5f655216a8cbb34d4f5097921885b5fd1f9c25b24fbb1b8d6b11b10f8c647b09"],
    [multi, "973e78341ba5c8d969d520c66bb982b7408cf214", "b46430fbb9d44b3a17abda896909c8768e82fe323ba6edd658684caac2376b39"],
  ])("matches git hash-object for %j", async (text, sha1, sha256) => {
    expect(await blobSha(text)).toBe(sha1);
    expect(await blobSha(text, "SHA-256")).toBe(sha256);
  });
});

describe("isSamePublish", () => {
  const H = "a".repeat(40);
  const files = [
    { path: ".github/workflows/a.yml", content: "hello\n" },
    { path: ".github/workflows/b.yml", content: null },
  ];
  const commit = (over: Partial<{ parent: string; a: string; bStatus: string; extra: boolean }> = {}) => ({
    parents: [{ sha: over.parent ?? H }],
    files: [
      { filename: ".github/workflows/a.yml", status: "modified", sha: over.a ?? "ce013625030ba8dba906f756967f9e9ca394464a" },
      { filename: ".github/workflows/b.yml", status: over.bStatus ?? "removed", sha: null },
      ...(over.extra ? [{ filename: ".github/ci-graph.json", status: "added", sha: "0" }] : []),
    ],
  });
  it("accepts the same files on the same base", async () => {
    expect(await isSamePublish(commit(), H, files)).toBe(true);
  });
  it("accepts a SHA-256 repository's blob id", async () => {
    const H256 = "a".repeat(64);
    expect(await isSamePublish(commit({ parent: H256, a: await blobSha("hello\n", "SHA-256") }), H256, files)).toBe(true);
  });
  it.each([
    [{ parent: "b".repeat(40) }],
    [{ a: "0".repeat(40) }],
    [{ a: "0".repeat(64) }],
    [{ a: "ce013625030ba8dba906f756967f9e9ca394464a00" }],
    [{ a: "CE013625030BA8DBA906F756967F9E9CA394464A" }],
    [{ bStatus: "modified" }],
    [{ extra: true }],
  ])("rejects %j", async (over) => {
    expect(await isSamePublish(commit(over), H, files)).toBe(false);
  });
});

describe("classifyPublishError", () => {
  const gql = (type: string | undefined, message: string) => new GhError(422, { message, errors: [{ type, message }] });
  it.each<[GhError, string]>([
    [gql(undefined, 'Expected branch to point to "1111111111111111111111111111111111111111" but it did not. Pull and try again.'), "stale"],
    [gql("STALE_DATA", "something moved"), "stale"],
    [gql("UNPROCESSABLE", "Repository rule violations found\n\nChanges must be made through a pull request.\n\n"), "protected"],
    [gql(undefined, "Protected branch update failed for refs/heads/ci."), "protected"],
    [new GhError(403, { message: "Resource not accessible by integration" }), "forbidden"],
    [gql("FORBIDDEN", "Resource not accessible by integration"), "forbidden"],
    [gql(undefined, "refusing to allow a GitHub App to create or update workflow `.github/workflows/a.yml` without `workflows` permission"), "forbidden"],
    [new GhError(422, { message: "Reference already exists" }), "other"],
    [new GhError(502, null), "other"],
  ])("%#", (e, kind) => {
    expect(classifyPublishError(e)).toBe(kind);
  });
});

describe("b64", () => {
  it("encodes UTF-8", () => {
    expect(b64("")).toBe("");
    expect(b64("name: ci")).toBe(btoa("name: ci"));
    expect(b64("✓ 🚀")).toBe("4pyTIPCfmoA=");
  });
  it("handles inputs larger than one chunk", () => {
    const s = "é".repeat(50_000);
    expect(new TextDecoder().decode(Uint8Array.from(atob(b64(s)), (ch) => ch.charCodeAt(0)))).toBe(s);
  });
});

describe("buildCiTree", () => {
  const blob = (text: string | null, o: Partial<{ isBinary: boolean; isTruncated: boolean; byteSize: number }> = {}) => ({ oid: "o", text, isBinary: false, isTruncated: false, byteSize: text?.length ?? 0, ...o });
  const tree = (...names: [string, ReturnType<typeof blob>][]) => ({ entries: names.map(([name, object]) => ({ name, path: `.github/workflows/${name}`, type: "blob", object })) });
  const repo = (o: Partial<CiTreeRepo>): CiTreeRepo => ({ defaultBranchRef: { name: "master" }, ciRef: null, ci: null, layout: null, release: null, def: null, ...o });

  it("no ci branch: null baseHead, no ci files, missing release ignored", () => {
    const t = buildCiTree(repo({ def: tree(["a.yml", blob("jobs: {}")]) }));
    expect(t).toEqual({ baseHead: null, defaultBranch: "master", heads: {}, layout: null, skipped: [], files: [{ branch: "master", path: ".github/workflows/a.yml", text: "jobs: {}", oid: "o" }] });
  });
  it("lists a default branch named release or ci once", () => {
    const rel = buildCiTree(repo({ defaultBranchRef: { name: "release" }, def: tree(["a.yml", blob("x")]), release: tree(["a.yml", blob("x")]) }));
    expect(rel.files.map((f) => f.branch)).toEqual(["release"]);
    const ci = buildCiTree(repo({ defaultBranchRef: { name: "ci" }, ciRef: { target: { oid: "h" } }, ci: tree(["a.yml", blob("x")]), def: tree(["a.yml", blob("x")]) }));
    expect(ci.files.map((f) => f.branch)).toEqual(["ci"]);
    expect(ci.baseHead).toBe("h");
  });
  it("skips binary, truncated, >1 MB blobs and non-yaml entries", () => {
    const t = buildCiTree(
      repo({
        ci: tree(["ok.yml", blob("x")], ["bin.yml", blob(null, { isBinary: true })], ["cut.yaml", blob("x", { isTruncated: true })], ["big.yml", blob("x", { byteSize: 1_000_001 })], ["README.md", blob("x")]),
        layout: blob("{}", { byteSize: 2_000_000 }),
      }),
    );
    expect(t.files.map((f) => f.path)).toEqual([".github/workflows/ok.yml"]);
    expect(t.skipped).toEqual(["ci:.github/ci-graph.json", "ci:.github/workflows/bin.yml", "ci:.github/workflows/cut.yaml", "ci:.github/workflows/big.yml"]);
    expect(t.layout).toBeNull();
  });
  it("returns a usable layout", () => {
    expect(buildCiTree(repo({ layout: blob('{"a":1}') })).layout).toBe('{"a":1}');
  });
});
