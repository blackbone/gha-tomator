import { describe, expect, it } from "vitest";
import { GhError } from "./gh";
import { b64, classifyPublishError, prBranchName, serverValidate, validatePaths } from "./publish";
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
  it("accepts a valid DAG", () => {
    expect(serverValidate(P, "jobs:\n  a: {}\n  b:\n    needs: a\n  c:\n    needs: [a, b]\n")).toBeNull();
  });
  it("rejects a cycle", () => {
    expect(serverValidate(P, "jobs:\n  a:\n    needs: b\n  b:\n    needs: a\n")).toMatch(/cycle/);
  });
  it("rejects unknown needs", () => {
    expect(serverValidate(P, "jobs:\n  a:\n    needs: nope\n")).toMatch(/unknown nope/);
  });
  it("rejects bad YAML and missing jobs", () => {
    expect(serverValidate(P, "jobs: [\n")).toMatch(/^\.github/);
    expect(serverValidate(P, "on: push\n")).toMatch(/no jobs/);
  });
  it("checks JSON for the layout file", () => {
    expect(serverValidate(".github/ci-graph.json", '{"a":1}')).toBeNull();
    expect(serverValidate(".github/ci-graph.json", "{bad")).toMatch(/invalid JSON/);
  });
});

describe("prBranchName", () => {
  it("formats ci-edit/<login>-<UTC timestamp>", () => {
    expect(prBranchName("octo-cat", new Date("2026-12-10T09:08:07.654Z"))).toBe("ci-edit/octo-cat-20261210T090807");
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
