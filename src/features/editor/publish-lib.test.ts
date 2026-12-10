import { describe, expect, it } from "vitest";
import { compareUrl, defaultMessage, publishBody, rebase, rebaseFile } from "./publish-lib";

const P = ".github/workflows/build.yml";
const WF = `on: workflow_call
jobs:
  prepare:
    runs-on: ubuntu-latest
    steps: [{ run: a }]
  package:
    runs-on: ubuntu-latest
    steps: [{ run: b }]
`;
const SHA = "a".repeat(40);

describe("publishBody", () => {
  it("keeps only files whose text changed, deletions as null", () => {
    const b = publishBody(
      [
        { path: P, before: WF, after: WF },
        { path: ".github/workflows/x.yml", before: WF, after: WF + "# x\n" },
        { path: ".github/workflows/y.yml", before: WF, after: null },
      ],
      SHA, "commit", "msg",
    );
    expect(b).toEqual({
      files: [{ path: ".github/workflows/x.yml", content: WF + "# x\n" }, { path: ".github/workflows/y.yml", content: null }],
      baseHead: SHA, mode: "commit", message: "msg",
    });
  });

  it("keeps the delete of an existing empty file", () => {
    expect(publishBody([{ path: P, before: "", after: null }], SHA, "commit", "m").files).toEqual([{ path: P, content: null }]);
  });

  it("drops a file created and deleted again", () => {
    const gone = { path: ".github/workflows/tmp.yml", before: null, after: null };
    expect(publishBody([gone, { path: P, before: WF, after: null }], SHA, "pr", "m").files).toEqual([{ path: P, content: null }]);
    expect(defaultMessage([gone, { path: P, before: WF, after: null }])).toBe("ci(build): delete build.yml");
  });
});

describe("defaultMessage", () => {
  const needs = WF.replace("  package:\n    runs-on", "  package:\n    needs: prepare\n    runs-on");
  it("add job", () => {
    expect(defaultMessage([{ path: P, before: WF, after: WF + "  sign:\n    runs-on: ubuntu-latest\n" }])).toBe("ci(build): add job sign");
  });
  it("needs change", () => {
    expect(defaultMessage([{ path: P, before: WF, after: needs }])).toBe("ci(build): package needs prepare");
    expect(defaultMessage([{ path: P, before: needs, after: WF }])).toBe("ci(build): package drops prepare");
  });
  it("delete job", () => {
    const after = WF.replace(/  package:[\s\S]*$/, "");
    expect(defaultMessage([{ path: P, before: WF, after }])).toBe("ci(build): remove job package");
  });
  it("falls back to update when either side fails to parse", () => {
    expect(defaultMessage([{ path: P, before: WF + "  bad: [\n", after: WF }])).toBe("ci(build): update build.yml");
  });
  it("add job and needs together, several files, fallback", () => {
    const after = needs + "  sign:\n    runs-on: ubuntu-latest\n";
    expect(defaultMessage([{ path: P, before: WF, after }])).toBe("ci(build): add job sign; package needs prepare");
    expect(defaultMessage([
      { path: P, before: WF, after: WF + "# c\n" },
      { path: ".github/ci-graph.json", before: null, after: "{}" },
      { path: ".github/workflows/same.yml", before: WF, after: WF },
    ])).toBe("ci(build, ci-graph): build: update build.yml; ci-graph: update ci-graph.json");
  });
});

describe("rebase", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i}`).join("\n") + "\n";
  const original = lines(20);
  const edited = original.replace("l2\n", "l2 edited\n");
  it("passthrough when upstream unchanged", () => {
    expect(rebase(original, edited, original)).toEqual({ ok: true, text: edited });
  });
  it("clean when upstream changed another region", () => {
    const fresh = original.replace("l17\n", "l17 upstream\n");
    expect(rebase(original, edited, fresh)).toEqual({ ok: true, text: edited.replace("l17\n", "l17 upstream\n") });
  });
  it("conflict on the same line", () => {
    expect(rebase(original, edited, original.replace("l2\n", "l2 upstream\n"))).toEqual({ ok: false, conflict: "overlap" });
  });
  it("new file: kept while absent upstream, conflict when upstream created it differently", () => {
    expect(rebase(null, "a: 1\n", null)).toEqual({ ok: true, text: "a: 1\n" });
    expect(rebase(null, "a: 1\n", "a: 1\n")).toEqual({ ok: true, text: "a: 1\n" });
    expect(rebase(null, "a: 1\n", "b: 2\n")).toEqual({ ok: false, conflict: "overlap" });
  });
  it("conflict when deleted upstream", () => {
    expect(rebase(original, edited, null)).toEqual({ ok: false, conflict: "deleted" });
  });
});

describe("rebaseFile", () => {
  const J = ".github/ci-graph.json";
  it("writes ci-graph.json whole: new file after HEAD moved, or upstream changed it", () => {
    expect(rebaseFile({ path: J, before: "", after: "{}\n" }, null)).toEqual({ ok: true, text: "{}\n" });
    expect(rebaseFile({ path: J, before: "{\"a\":1}\n", after: "{}\n" }, "{\"b\":2}\n")).toEqual({ ok: true, text: "{}\n" });
  });
  it("rebases workflows as text", () => {
    expect(rebaseFile({ path: ".github/workflows/a.yml", before: "a: 1\n", after: "a: 2\n" }, null)).toEqual({ ok: false, conflict: "deleted" });
  });
});

it("compareUrl", () => {
  expect(compareUrl("org", "repo", "abc", "ci-edit/me-1")).toBe("https://github.com/org/repo/compare/abc...ci-edit/me-1");
});
