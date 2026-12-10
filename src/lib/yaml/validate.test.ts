import { describe, expect, it } from "vitest";
import { cycleIfConnect, cycleMessage, validateWorkflow, validateWorkflowFull } from "./validate";

const REUSABLE = `on:
  workflow_call:
    inputs:
      env:
        type: string
        required: true
    secrets:
      token:
        required: false
jobs:
  build:
    runs-on: [self-hosted, linux]
    steps:
      - run: echo \${{ inputs.env }}
  deploy:
    needs: build
    uses: org/repo/.github/workflows/deploy.yml@main
    with:
      env: \${{ inputs.env }}
    secrets: inherit
`;

const lines = (issues: { message: string; line?: number }[]) => issues.map((i) => [i.line, i.message]);

describe("validateWorkflowFull", () => {
  it("passes a valid reusable workflow", async () => {
    expect(await validateWorkflowFull("f.yml", REUSABLE)).toEqual([]);
  });

  it("reports schema errors with lines", async () => {
    const t = `on: push
foo: 1
jobs:
  a:
    runs-on: {x: 1}
    steps:
      - run: echo
  b:
    uses: org/repo/.github/workflows/x.yml@main
    steps:
      - run: echo
`;
    expect(lines(await validateWorkflowFull("f.yml", t))).toEqual([
      [2, "Unexpected value 'foo'"],
      [5, "Unexpected value 'x'"],
      [10, "Unexpected value 'steps'"],
    ]);
  });

  it("keeps needs reference and cycle checks", async () => {
    const t = "on: push\njobs:\n  a:\n    runs-on: x\n    needs: [b, zz]\n    steps: [{run: echo}]\n  b:\n    runs-on: x\n    needs: a\n    steps: [{run: echo}]\n";
    expect((await validateWorkflowFull("f.yml", t)).map((i) => i.message)).toEqual(["job a: needs unknown job zz", "needs cycle: a → b → a"]);
  });

  it("reports a missing on: and runs-on once, from the schema", async () => {
    const t = "jobs:\n  a:\n    steps:\n      - run: echo\n";
    expect(lines(await validateWorkflowFull("f.yml", t))).toEqual([
      [3, "Required property is missing: runs-on"],
      [1, "Required property is missing: on"],
    ]);
  });

  it("returns only the YAML parse error for broken YAML", async () => {
    const issues = await validateWorkflowFull("f.yml", "on: [\n");
    expect(issues).toHaveLength(1);
    expect(issues).toEqual(validateWorkflow("f.yml", "on: [\n"));
  });
});

describe("validateWorkflow", () => {
  it("reports missing on:, missing runs-on/uses and unknown needs", () => {
    const t = "jobs:\n  a:\n    steps: [{run: echo}]\n  b:\n    runs-on: x\n    needs: zz\n    steps: [{run: echo}]\n";
    expect(validateWorkflow("f.yml", t)).toEqual([
      { path: "f.yml", message: "missing on:" },
      { path: "f.yml", job: "a", message: "job a: needs runs-on or uses" },
      { path: "f.yml", job: "b", message: "job b: needs unknown job zz" },
    ]);
  });
});

describe("cycleMessage", () => {
  const jobs = [
    { id: "prepare", needs: [] },
    { id: "compile", needs: ["prepare"] },
    { id: "package", needs: ["compile"] },
  ];
  it("shows the cycle in arrow direction starting at the edge target", () => {
    const c = cycleIfConnect(jobs, "package", "prepare")!;
    expect(cycleMessage("package", "prepare", c)).toBe("Edge package → prepare rejected: cycle prepare → compile → package → prepare");
  });
  it("ignores a cycle already in the file that the new edge is not part of", () => {
    const withCycle = [...jobs, { id: "x", needs: ["y"] }, { id: "y", needs: ["x"] }];
    expect(cycleIfConnect(withCycle, "prepare", "package")).toBeNull();
    expect(cycleIfConnect(withCycle, "package", "prepare")).toEqual(["prepare", "package", "compile", "prepare"]);
  });
  it("rotates whatever start findCycle picked", () => {
    expect(cycleMessage("b", "a", ["b", "a", "b"])).toBe("Edge b → a rejected: cycle a → b → a");
    expect(cycleMessage("c", "a", ["b", "a", "c", "b"])).toBe("Edge c → a rejected: cycle a → b → c → a");
  });
});
