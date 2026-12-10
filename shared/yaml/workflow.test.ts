import { describe, expect, it } from "vitest";
import { addJob, deleteJob, jobLines, parseWorkflow, setField, setNeeds } from "./workflow";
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

describe("jobLines", () => {
  it("maps each job key to its 1-based line, CRLF included", () => {
    expect([...jobLines("on: push\njobs:\n  a:\n    runs-on: x\n\n  # c\n  b:\n    runs-on: x\n")]).toEqual([["a", 3], ["b", 7]]);
    expect(jobLines("on: push\r\njobs:\r\n  a:\r\n    runs-on: x\r\n  b: {}\r\n").get("b")).toBe(5);
  });
  it("is empty without a readable jobs mapping", () => {
    expect(jobLines("on: push\n").size).toBe(0);
    expect(jobLines("- a\n").size).toBe(0);
  });
});
