import { describe, expect, it } from "vitest";
import { parseWorkflow, type JobInfo } from "@shared/yaml/workflow";
import { blockReason, commitDraft, FIELDS, readonlyFacts, splitFileKey } from "./properties-lib";

const WF = `on: push
defaults: &d
  name: shared
jobs:
  build:
    name: Build
    runs-on: [self-hosted, linux]
    timeout-minutes: 30
    env: { A: 1 }
    strategy:
      matrix:
        os: [a, b, c]
    concurrency: x
    steps:
      - run: a
  aliased:
    name: *d
    needs: [build]
    runs-on: ubuntu-latest
  flow: { runs-on: ubuntu-latest }
  call:
    uses: o/r/.github/workflows/x.yml@ci
    strategy:
      matrix: \${{ fromJSON(needs.x.outputs.m) }}
`;
const jobs = (() => {
  const p = parseWorkflow(WF);
  if (!p.ok) throw new Error(p.error);
  return Object.fromEntries(p.jobs.map((j) => [j.id, j])) as Record<string, JobInfo>;
})();
const RW = { readonly: false, canWrite: true };

describe("blockReason", () => {
  it("editable scalar fields have no reason", () => {
    expect(blockReason(jobs.build!, "name", RW)).toBeUndefined();
    expect(blockReason(jobs.build!, "if", RW)).toBeUndefined();
    expect(blockReason(jobs.aliased!, "runs-on", RW)).toBeUndefined();
    expect(blockReason(jobs.aliased!, "needs", RW)).toBeUndefined();
  });
  it("read-only file and missing push permission block every field", () => {
    expect(blockReason(jobs.build!, "name", { readonly: true, canWrite: true })).toMatch(/read-only file/);
    expect(blockReason(jobs.build!, "if", { readonly: false, canWrite: false })).toBe("write access required");
  });
  it("locked fields point to the YAML tab", () => {
    expect(blockReason(jobs.build!, "runs-on", RW)).toBe("not a scalar: edit in the YAML tab");
    expect(blockReason(jobs.aliased!, "name", RW)).toBe("defined via alias: edit in the YAML tab");
  });
  it("runs-on and timeout-minutes are not allowed next to uses", () => {
    expect(blockReason(jobs.call!, "runs-on", RW)).toBe("not allowed with uses");
    expect(blockReason(jobs.call!, "timeout-minutes", RW)).toBe("not allowed with uses");
    expect(blockReason(jobs.call!, "if", RW)).toBeUndefined();
  });
  it("needs follows the file and permission rules", () => {
    expect(blockReason(jobs.build!, "needs", { readonly: false, canWrite: false })).toBe("write access required");
  });
  it("a locked job blocks fields it doesn't define", () => {
    expect(blockReason(jobs.flow!, "if", RW)).toBe("flow-style job: edit in the YAML tab");
  });
});

describe("readonlyFacts", () => {
  it("static matrix, concurrency, counts", () => {
    expect(readonlyFacts(jobs.build!)).toEqual(["matrix: 3 combinations", "concurrency: set", "steps: 1 · env: 1"]);
  });
  it("singular matrix combination", () => {
    expect(readonlyFacts({ ...jobs.build!, matrix: { kind: "static", size: 1 } })[0]).toBe("matrix: 1 combination");
  });
  it("uncountable steps/env show as set", () => {
    expect(readonlyFacts({ ...jobs.build!, matrix: null, concurrency: false, steps: undefined, env: undefined })).toEqual(["steps: set · env: set"]);
  });
  it("uses and dynamic matrix", () => {
    expect(readonlyFacts(jobs.call!)).toEqual(["uses: o/r/.github/workflows/x.yml@ci", "matrix: dynamic", "steps: 0 · env: 0"]);
  });
});

it("FIELDS read the job values", () => {
  expect(FIELDS.map((f) => f.value(jobs.build!))).toEqual(["Build", "(expression)", undefined, "30"]);
});

it("splitFileKey keeps colons in the path", () => {
  expect(splitFileKey("ci:.github/workflows/a:b.yml")).toEqual({ branch: "ci", path: ".github/workflows/a:b.yml" });
});

describe("commitDraft", () => {
  const spy = (ok: boolean) => {
    const calls: string[] = [];
    return { calls, set: (v: string) => (calls.push(v), ok) };
  };
  it("unchanged (after trimming) writes nothing and shows the value", () => {
    const s = spy(true);
    expect(commitDraft("build  ", "build", s.set)).toBe("build");
    expect(s.calls).toEqual([]);
  });
  it("changed draft is written trimmed and shown", () => {
    const s = spy(true);
    expect(commitDraft(" Build ", "build", s.set)).toBe("Build");
    expect(s.calls).toEqual(["Build"]);
  });
  it("rejected draft reverts to the value", () => {
    const s = spy(false);
    expect(commitDraft("x", "build", s.set)).toBe("build");
    expect(s.calls).toEqual(["x"]);
  });
});
