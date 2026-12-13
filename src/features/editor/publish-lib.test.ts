import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/client";
import { compareUrl, defaultMessage, outcomeOf, publishBody, rebase, rebaseAll, rebaseFile } from "./publish-lib";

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

describe("rebase of an already written edit", () => {
  it("takes upstream text equal to the edit as a clean rebase", () => {
    expect(rebase("a: 1\n", "a: 2\n", "a: 2\n")).toEqual({ ok: true, text: "a: 2\n" });
  });
});

describe("rebase of a file put back after an upstream delete", () => {
  it("treats the empty original as a new file: no merge into a file ci created again", () => {
    expect(rebase("", "mine: 1\n", "theirs: 1\n")).toEqual({ ok: false, conflict: "overlap" });
    expect(rebase("", "mine: 1\n", null)).toEqual({ ok: true, text: "mine: 1\n" });
  });
});

describe("rebase: YAML comments and CRLF", () => {
  const crlf = (t: string) => t.replace(/\n/g, "\r\n");
  const base = "# build\non: workflow_call\njobs:\n  lint: # fast\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo lint\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test\n";

  it("keeps independent edits and comments byte-for-byte, CRLF included", () => {
    for (const t of [(x: string) => x, crlf]) {
      const mine = t(base.replace("echo test", "echo mine")), theirs = t(base.replace("# build", "# build, by them"));
      expect(rebase(t(base), mine, theirs)).toEqual({ ok: true, text: t(base.replace("echo test", "echo mine").replace("# build", "# build, by them")) });
    }
  });

  it("conflicts when both sides change the same commented line, CRLF included", () => {
    for (const t of [(x: string) => x, crlf])
      expect(rebase(t(base), t(base.replace("# fast", "# mine")), t(base.replace("# fast", "# theirs")))).toEqual({ ok: false, conflict: "overlap" });
  });
});

describe("rebaseAll", () => {
  const tree = (files: { path: string; text: string }[]) => ({ baseHead: "b".repeat(40), defaultBranch: "master", layout: null, skipped: [], files: files.map((f) => ({ branch: "ci", oid: "", ...f })) });
  const lines = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n") + "\n";

  it("rebases clean files, keeps the user's text on conflicts, re-adds deleted files and skips the layout", () => {
    const fresh = tree([
      { path: "a.yml", text: lines.replace("l19", "l19 up") },
      { path: "b.yml", text: lines.replace("l1\n", "l1 up\n") },
    ]);
    const r = rebaseAll(
      [
        { path: "a.yml", before: lines, after: lines.replace("l1\n", "l1 me\n") },
        { path: "b.yml", before: lines, after: lines.replace("l1\n", "l1 me\n") },
        { path: "c.yml", before: "x: 1\n", after: "x: 2\n" },
        { path: ".github/ci-graph.json", before: "", after: "{}" },
      ],
      fresh,
    );
    expect(r.texts).toEqual({
      "ci:a.yml": lines.replace("l1\n", "l1 me\n").replace("l19", "l19 up"),
      "ci:b.yml": lines.replace("l1\n", "l1 me\n"),
      "ci:c.yml": "x: 2\n",
    });
    expect(r.conflicts).toEqual([{ path: "b.yml", conflict: "overlap", base: lines }, { path: "c.yml", conflict: "deleted", base: "x: 1\n" }]);
    expect(r.tree.files.map((f) => [f.path, f.text])).toEqual([["a.yml", fresh.files[0]!.text], ["b.yml", fresh.files[1]!.text], ["c.yml", ""]]);
    expect(fresh.files).toHaveLength(2); // input untouched
  });

  it("refuses an edited file that became binary or over 1 MB upstream instead of putting it back empty", () => {
    const fresh = { ...tree([]), skipped: ["ci:big.yml"] };
    expect(() => rebaseAll([{ path: "big.yml", before: "x: 1\n", after: "x: 2\n" }], fresh)).toThrow(/big\.yml is now binary or over 1 MB/);
  });
});

describe("outcomeOf", () => {
  const commit = { mode: "commit" as const, oid: SHA, url: "https://github.com/o/r/commit/x" };

  it("maps a result to done, an empty body to unknown", () => {
    expect(outcomeOf({ result: commit })).toEqual({ kind: "done", result: commit });
    expect(outcomeOf({ result: null })).toEqual({ kind: "unknown" });
  });

  it("maps 409 stale with and without head", () => {
    expect(outcomeOf({ error: new ApiError(409, { error: "stale", message: "moved", head: "c".repeat(40) }) })).toEqual({ kind: "stale", head: "c".repeat(40) });
    expect(outcomeOf({ error: new ApiError(409, { error: "stale", head: null }) })).toEqual({ kind: "stale", head: null });
  });

  it("maps 409 protected with GitHub's message", () => {
    expect(outcomeOf({ error: new ApiError(409, { error: "protected", message: "Protected branch update failed" }) })).toEqual({ kind: "protected", message: "Protected branch update failed" });
  });

  it("maps a network failure to unknown and the rest to errorText", () => {
    expect(outcomeOf({ error: new TypeError("Failed to fetch") })).toEqual({ kind: "unknown" });
    expect(outcomeOf({ error: new ApiError(422, { error: "invalid", message: "a.yml: bad" }) })).toEqual({ kind: "error", text: "422: a.yml: bad" });
    expect(outcomeOf({ error: new ApiError(403, { message: "Resource not accessible" }) })).toEqual({ kind: "error", text: "Forbidden: Resource not accessible" });
    expect(outcomeOf({ error: new Error("boom") })).toEqual({ kind: "error", text: "boom" });
  });
});
