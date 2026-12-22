import { describe, expect, it } from "vitest";
import type { Job, Run } from "@/api/types";
import { externalLive, liveCls, liveState, mergeStates, workflowsOf } from "./live";
import { buildExternal, buildGraph } from "./model";

const st = (status: string, conclusion: string | null = null) => ({ status, conclusion }) as Pick<Job, "status" | "conclusion">;

describe("liveCls", () => {
  it.each([
    ["success", st("completed", "success"), "outline-ok", false],
    ["failure", st("completed", "failure"), "outline-bad", false],
    ["timed out", st("completed", "timed_out"), "outline-bad", false],
    ["cancelled", st("completed", "cancelled"), "outline-fg-subtle", false],
    ["skipped", st("completed", "skipped"), "outline-fg-subtle", false],
    ["running", st("in_progress"), "outline-warn", true],
    ["queued", st("queued"), "outline-warn", false],
    ["waiting", st("waiting"), "outline-warn", false],
    ["pending", st("pending"), "outline-warn", false],
  ])("%s", (_, s, color, pulse) => {
    const files = [{ branch: "master", path: ".github/workflows/main.yml", text: "on: push\njobs:\n  a:\n    runs-on: x\n", oid: "1" }];
    const g = buildGraph(files, null, "acme", "app", new Set(), true);
    const run = { id: 1, ...s } as Run;
    const live = liveState(g.nodes, g.edges, new Map([["main.yml", { run, jobs: [{ name: "a", ...s } as Job] }]]));
    for (const id of ["master:.github/workflows/main.yml", "master:.github/workflows/main.yml#a"]) {
      const cls = liveCls(live.get(id))!;
      expect(cls).toContain(color);
      expect(cls.includes("dag-pulse")).toBe(pulse);
    }
  });

  it("draws no outline without a run", () => {
    expect(liveCls(undefined)).toBeUndefined();
  });
});

describe("mergeStates", () => {
  it("prefers running, then waiting, then failure, then success", () => {
    expect(mergeStates([st("completed", "success"), st("completed", "failure"), st("queued"), st("in_progress")])).toEqual(st("in_progress"));
    expect(mergeStates([st("completed", "success"), st("completed", "failure"), st("queued")])).toEqual(st("queued"));
    expect(mergeStates([st("completed", "success"), st("completed", "failure")])).toEqual(st("completed", "failure"));
    expect(mergeStates([st("completed", "skipped"), st("completed", "success")])).toEqual(st("completed", "success"));
    expect(mergeStates([])).toBeUndefined();
  });
});

describe("liveState", () => {
  const CI_TEXT = "on: workflow_call\njobs:\n  build:\n    runs-on: x\n";
  const call = (name: string) => `on: push\njobs:\n  ${name}:\n    uses: acme/app/.github/workflows/build.yml@ci\n`;
  const files = [
    { branch: "ci", path: ".github/workflows/build.yml", text: CI_TEXT, oid: "1" },
    { branch: "ci", path: ".github/workflows/lonely.yml", text: CI_TEXT, oid: "4" },
    { branch: "master", path: ".github/workflows/a.yml", text: call("one"), oid: "2" },
    { branch: "master", path: ".github/workflows/b.yml", text: call("two"), oid: "3" },
  ];
  const g = buildGraph(files, null, "acme", "app", new Set(), true);
  const B = "ci:.github/workflows/build.yml";

  it("gives a ci file and its jobs the latest calling run, matrix legs included", () => {
    const last = new Map([
      ["a.yml", { run: { id: 1, status: "completed", conclusion: "success" } as Run, jobs: [{ name: "one / build", ...st("completed", "success") } as Job] }],
      ["b.yml", { run: { id: 2, status: "completed", conclusion: "failure" } as Run, jobs: [{ name: "two / build (linux)", ...st("completed", "success") }, { name: "two / build (mac)", ...st("completed", "failure") }] as Job[] }],
    ]);
    const live = liveState(g.nodes, g.edges, last);
    expect(live.get(B)).toMatchObject({ tone: "bad", run: { id: 2 } });
    expect(live.get(`${B}#build`)).toMatchObject({ tone: "bad", pulse: false });
    expect(live.get("ci:.github/workflows/lonely.yml")).toBeUndefined();
  });

  it("lists the calling entry workflows of a ci file, an entry file's own and none for an uncalled file", () => {
    expect(workflowsOf(g.nodes, g.edges, B)).toEqual(["a.yml", "b.yml"]);
    expect(workflowsOf(g.nodes, g.edges, "master:.github/workflows/b.yml")).toEqual(["b.yml"]);
    expect(workflowsOf(g.nodes, g.edges, "ci:.github/workflows/lonely.yml")).toEqual([]);
  });
});

describe("externalLive", () => {
  const job = (name: string, status: string, conclusion: string | null, steps: { name: string; status: string; conclusion: string | null }[] = []) => ({ name, status, conclusion, steps }) as unknown as Job;
  const run = { id: 9 } as Run;
  const jobs = [job("call", "completed", "failure"), job("call / a", "completed", "success"), job("call / b (1)", "completed", "failure"), job("lint", "in_progress", null, [{ name: "Run o/r@v1", status: "in_progress", conclusion: null }])];
  it("takes `<caller> / <called>` jobs of a reusable workflow and the caller job for its frame", () => {
    const g = buildExternal({ kind: "workflow", path: ".github/workflows/x.yml", ref: "v1", text: "on: workflow_call\njobs:\n  a:\n    runs-on: x\n  b:\n    runs-on: x\n  c:\n    runs-on: x\n" }, "o/r/.github/workflows/x.yml@v1");
    const l = externalLive(g.nodes, { workflow: "main.yml", job: "call" }, { run, jobs });
    expect(l.get("ext")).toMatchObject({ tone: "bad", run });
    expect(l.get("ext#a")).toMatchObject({ tone: "ok" });
    expect(l.get("ext#b")).toMatchObject({ tone: "bad" });
    expect(l.has("ext#c")).toBe(false);
  });
  it("gives an action's frame and nodes the calling step's status", () => {
    const g = buildExternal({ kind: "action", path: "action.yml", ref: "v1", text: "runs:\n  using: node20\n  main: i.js\n" }, "o/r@v1");
    const l = externalLive(g.nodes, { workflow: "main.yml", job: "lint", step: "Run o/r@v1" }, { run, jobs });
    expect(l.get("ext")).toMatchObject({ tone: "warn", pulse: true });
    expect(l.get("ext#0")).toMatchObject({ tone: "warn", pulse: true });
    expect(externalLive(g.nodes, { workflow: "main.yml", job: "lint", step: "other" }, { run, jobs }).size).toBe(0);
  });
});
