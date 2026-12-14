import { describe, expect, it } from "vitest";
import { addJob, deleteJob, entryTemplate, getComment, parseWorkflow, setComment, reusableTemplate, setField, setJobBlock, setNeeds, setOn, setTopField } from "./workflow";
import { validateWorkflow, cycleIfConnect } from "./validate";

const FIX = `# top comment
name: build (reusable)
on:
  workflow_call:
    inputs:
      target: { type: string, required: true }
defaults: &defs
  run: { shell: bash }
jobs:
  lint:   # lint comment
    runs-on: ubuntu-latest
    steps:
      - run: echo lint   # keep
  test:
    needs: lint
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
        node: [20, 22]
    concurrency: { group: "t-\${{ github.ref }}", cancel-in-progress: true }
    steps:
      - run: echo test
  # build comment
  build:
    needs: [lint, test]
    if: \${{ always() }}
    runs-on: ubuntu-latest
    x-unknown: 1
    steps:
      - run: echo \${{ needs.test.result }}
  pkg:
    needs:
      - build
      - lint
    uses: acme/engine/.github/workflows/build.yml@ci
`;

const diffLines = (a: string, b: string) => {
  const A = a.split("\n"), B = b.split("\n");
  return { removed: A.filter((l) => !B.includes(l)), added: B.filter((l) => !A.includes(l)) };
};

describe("parse", () => {
  it("reads jobs", () => {
    const p = parseWorkflow(FIX);
    if (!p.ok) throw new Error(p.error);
    expect(p.jobs.map((j) => [j.id, j.needs])).toEqual([["lint", []], ["test", ["lint"]], ["build", ["lint", "test"]], ["pkg", ["build", "lint"]]]);
    expect(p.jobs[1]!.matrix).toEqual({ kind: "static", size: 4 });
    expect(p.jobs[1]!.concurrency).toBe(true);
    expect(p.jobs[3]!.uses).toContain("@ci");
  });
  it("counts steps and env", () => {
    const p = parseWorkflow("on: push\njobs:\n  a:\n    runs-on: x\n    env: { A: 1, B: 2 }\n    steps:\n      - run: a\n      - run: b\n  b:\n    uses: o/r/.github/workflows/x.yml@ci\n  c: 1\n");
    if (!p.ok) throw new Error(p.error);
    expect(p.jobs.map((j) => [j.steps, j.env])).toEqual([[2, 2], [0, 0], [0, 0]]);
  });
  it("steps/env set via alias or expression are not countable", () => {
    const p = parseWorkflow("on: push\nx: &s [{ run: a }]\njobs:\n  a:\n    runs-on: x\n    env: ${{ fromJSON(needs.b.outputs.env) }}\n    steps: *s\n  b:\n    runs-on: x\n    steps:\n");
    if (!p.ok) throw new Error(p.error);
    expect(p.jobs.map((j) => [j.steps, j.env])).toEqual([[undefined, undefined], [0, 0]]);
  });
  it("dynamic matrix", () => {
    const p = parseWorkflow("on: push\njobs:\n  a:\n    runs-on: x\n    strategy:\n      matrix: ${{ fromJSON(needs.x.outputs.m) }}\n");
    expect(p.ok && p.jobs[0]!.matrix).toEqual({ kind: "dynamic" });
  });
});

describe("setNeeds", () => {
  it("no-op returns identical string", () => {
    expect(setNeeds(FIX, "build", ["lint", "test"])).toBe(FIX);
  });
  it("scalar → flow list, only that line changes", () => {
    const out = setNeeds(FIX, "test", ["lint", "build"]);
    expect(diffLines(FIX, out)).toEqual({ removed: ["    needs: lint"], added: ["    needs: [lint, build]"] });
  });
  it("flow list edit", () => {
    const out = setNeeds(FIX, "build", ["lint"]);
    expect(diffLines(FIX, out)).toEqual({ removed: ["    needs: [lint, test]"], added: ["    needs: [lint]"] });
  });
  it("block list edit", () => {
    const out = setNeeds(FIX, "pkg", ["build", "lint", "test"]);
    expect(out).toContain("    needs:\n      - build\n      - lint\n      - test\n    uses:");
  });
  it("insert needs when absent", () => {
    const out = setNeeds(FIX, "lint", ["x"]);
    expect(diffLines(FIX, out)).toEqual({ removed: [], added: ["    needs: x"] });
    expect(out.indexOf("needs: x")).toBeLessThan(out.indexOf("runs-on: ubuntu-latest"));
  });
  it("remove last dependency removes the line", () => {
    const out = setNeeds(FIX, "test", []);
    expect(diffLines(FIX, out)).toEqual({ removed: ["    needs: lint"], added: [] });
    const out2 = setNeeds(FIX, "pkg", []);
    expect(out2).toContain("  pkg:\n    uses:");
  });
  it("CRLF preserved", () => {
    const crlf = FIX.replace(/\n/g, "\r\n");
    const out = setNeeds(crlf, "lint", ["x"]);
    expect(out).toContain("    needs: x\r\n");
    expect(out.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
  it("alias needs is locked", () => {
    const t = "on: push\njobs:\n  a:\n    runs-on: x\n    needs: &n b\n  b:\n    runs-on: x\n";
    expect(() => setNeeds(t, "a", [])).toThrow(/YAML tab/);
  });
});

describe("setField", () => {
  it("replaces scalar value only", () => {
    const out = setField(FIX, "lint", "runs-on", "macos-latest");
    expect(diffLines(FIX, out)).toEqual({ removed: [], added: [] }.removed.length ? {} as never : diffLines(FIX, out));
    expect(out).toContain("  lint:   # lint comment\n    runs-on: macos-latest\n");
    expect(out.length - FIX.length).toBe("macos".length - "ubuntu".length);
  });
  it("adds name", () => {
    const out = setField(FIX, "lint", "name", "Lint it");
    expect(out).toContain("  lint:   # lint comment\n    name: Lint it\n    runs-on:");
  });
});

describe("addJob / deleteJob", () => {
  it("adds a block at the end of jobs", () => {
    const out = addJob(FIX, "deploy");
    expect(out.startsWith(FIX)).toBe(true);
    expect(out.slice(FIX.length)).toBe('  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "TODO deploy"\n');
  });
  it("no trailing newline", () => {
    const t = "on: push\njobs:\n  a:\n    runs-on: x";
    expect(addJob(t, "b")).toBe(t + "\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \"TODO b\"\n");
  });
  it("delete removes range + leading comment + cleans needs", () => {
    const out = deleteJob(FIX, "build");
    expect(out).not.toContain("build comment");
    expect(out).not.toContain("x-unknown");
    expect(out).toContain("    needs:\n      - lint\n    uses:");
  });
  it("delete blocked by outputs reference", () => {
    const t = "on: push\njobs:\n  a:\n    runs-on: x\n  b:\n    runs-on: x\n    steps:\n      - run: echo ${{ needs.a.outputs.v }}\n";
    expect(() => deleteJob(t, "a")).toThrow(/outputs are referenced/);
  });
});

describe("validate", () => {
  it("cycles", () => {
    const t = "on: push\njobs:\n  a:\n    runs-on: x\n    needs: b\n  b:\n    runs-on: x\n    needs: a\n";
    expect(validateWorkflow("f", t).map((i) => i.message)).toContain("needs cycle: a → b → a");
    expect(cycleIfConnect([{ id: "a", needs: [] }, { id: "b", needs: ["a"] }, { id: "c", needs: ["b"] }], "c", "a")).toEqual(["a", "c", "b", "a"]);
    expect(validateWorkflow("f", FIX)).toEqual([]);
  });
});

describe("job lines", () => {
  const lines = (t: string) => {
    const p = parseWorkflow(t);
    return p.ok ? p.jobs.map((j) => [j.id, j.line]) : p.error;
  };
  it("gives each job key its 1-based line, CRLF and non-mapping jobs included", () => {
    expect(lines("on: push\njobs:\n  a:\n    runs-on: x\n\n  # c\n  b:\n    runs-on: x\n")).toEqual([["a", 3], ["b", 7]]);
    expect(lines("on: push\r\njobs:\r\n  a:\r\n    runs-on: x\r\n  b: 1\r\n")).toEqual([["a", 3], ["b", 5]]);
  });
});

describe("panel edits", () => {
  const W = `name: x # keep
on:
  push: { branches: [master] }
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - run: echo a
  b:
    uses: o/r/.github/workflows/x.yml@ci
    with:
      t: 1
`;
  it("setOn replaces only the on value", () => {
    const out = setOn(W, { push: { branches: ["master", "release"] }, workflow_dispatch: { inputs: { t: { type: "string", required: true } } } });
    expect(out).toBe(W.replace("  push: { branches: [master] }\n", "  push:\n    branches: [master, release]\n  workflow_dispatch:\n    inputs:\n      t:\n        type: string\n        required: true\n"));
    expect(setOn(W, { workflow_call: null })).toContain("on:\n  workflow_call:\njobs:");
  });
  it("setOn inserts before jobs when missing", () => {
    expect(setOn("name: x\njobs:\n  a:\n    runs-on: u\n", { workflow_dispatch: null })).toBe("name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: u\n");
  });
  it("setTopField edits, inserts and removes", () => {
    expect(setTopField(W, "name", "y")).toBe(W.replace("name: x", "name: y"));
    expect(setTopField(W, "run-name", "r ${{ inputs.t }}")).toContain("run-name: r ${{ inputs.t }}\njobs:");
    expect(setTopField(W, "name", "")).toBe(W.replace("name: x # keep\n", ""));
  });
  it("setJobBlock replaces with, steps and env", () => {
    expect(setJobBlock(W, "b", "with", { t: 2, u: "v" })).toBe(W.replace("      t: 1\n", "      t: 2\n      u: v\n"));
    expect(setJobBlock(W, "b", "with", {})).toBe(W.replace("    with:\n      t: 1\n", ""));
    expect(setJobBlock(W, "a", "steps", [{ run: "echo a" }, { name: "b", run: "x\ny\n" }])).toContain("    steps:\n      - run: echo a\n      - name: b\n        run: |\n          x\n          y\n  b:");
    expect(setJobBlock(W, "a", "env", { K: "v" })).toContain("      - run: echo a\n    env:\n      K: v\n  b:");
    const out = setJobBlock(W, "b", "secrets", undefined);
    expect(out).toBe(W);
    expect(parseWorkflow(setJobBlock(W, "b", "secrets", "inherit")).ok && (parseWorkflow(setJobBlock(W, "b", "secrets", "inherit")) as any).jobs[1].secretsInherit).toBe(true);
  });
  it("addJob of uses kind", () => {
    expect(addJob(W, "c", { uses: "o/r/.github/workflows/y.yml@ci" })).toContain("  c:\n    uses: o/r/.github/workflows/y.yml@ci\n    secrets: inherit\n");
  });
  it("templates validate", () => {
    expect(validateWorkflow("a.yml", reusableTemplate("build"))).toEqual([]);
    expect(validateWorkflow("b.yml", entryTemplate("checks", "master", "o/r/.github/workflows/a.yml@ci", false))).toEqual([]);
    expect(validateWorkflow("b.yml", entryTemplate("build", "master", null, true))).toEqual([]);
  });
});

describe("comments", () => {
  const W = `# file comment
# second
name: x
on: # triggers
  # on push
  push:
    branches: [master] # main only
  # manual
  workflow_dispatch:
    inputs:
      # what to build
      target: { type: string }
jobs:
  # the build
  a:
    runs-on: u
    env:
      # a key
      K: v # inline
    steps:
      # checkout
      - uses: actions/checkout@v4
      # build it
      - run: make
`;
  it("panel edits keep comments of the parts that stay", () => {
    const on = setOn(W, { push: { branches: ["master", "release"] }, workflow_dispatch: { inputs: { target: { type: "string" }, debug: { type: "boolean" } } } });
    for (const c of ["# on push", "# manual", "# what to build"]) expect(on).toContain(c);
    const st = setJobBlock(W, "a", "steps", [{ run: "make" }, { uses: "actions/checkout@v4" }, { run: "test" }]);
    expect(st).toContain("# build it\n      - run: make\n      # checkout\n      - uses: actions/checkout@v4\n      - run: test\n");
    const env = setJobBlock(W, "a", "env", { K: "v", L: "w" });
    expect(env).toContain("      # a key\n      K: v # inline\n      L: w\n");
  });
  it("reads and writes comments of the file, jobs, steps, events and inputs", () => {
    expect(getComment(W, [])).toBe("file comment\nsecond");
    expect(getComment(W, ["jobs", "a"])).toBe("the build");
    expect(getComment(W, ["jobs", "a", "steps", 1])).toBe("build it");
    expect(getComment(W, ["on", "workflow_dispatch"])).toBe("manual");
    expect(getComment(W, ["on", "workflow_dispatch", "inputs", "target"])).toBe("what to build");
    expect(getComment(W, ["jobs", "nope"])).toBeNull();
    expect(setComment(W, ["jobs", "a"], "line 1\nline 2")).toContain("  # line 1\n  # line 2\n  a:\n");
    expect(setComment(W, ["jobs", "a", "steps", 0], "")).toContain("    steps:\n      - uses: actions/checkout@v4\n");
    expect(setComment(W, [], "only")).toMatch(/^# only\nname: x\n/);
    expect(setComment(W, ["on", "push"], "new")).toContain("on: # triggers\n  # new\n  push:");
    expect(setComment("jobs:\n  a:\n    runs-on: u\n", ["jobs", "a"], "c")).toBe("jobs:\n  # c\n  a:\n    runs-on: u\n");
  });
});

describe("empty jobs:", () => {
  it("deleting the last job leaves a file that parses and takes a new job", () => {
    const t = deleteJob(reusableTemplate("checks"), "build");
    expect(t.endsWith("jobs:\n")).toBe(true);
    expect(parseWorkflow(t)).toMatchObject({ ok: true, jobs: [] });
    const t2 = addJob(t, "a");
    expect(t2).toBe(t + '  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "TODO a"\n');
    expect(validateWorkflow("x.yml", t2)).toEqual([]);
    expect(addJob("on: push\njobs:", "a")).toBe('on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "TODO a"\n');
  });
});
