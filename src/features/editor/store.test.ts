import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CiTree } from "@shared/schemas";
import { validateWorkflow } from "@shared/yaml/validate";
import { parseLayout, serializeLayout } from "./model";
import { createEditorStore, useEditor } from "./store";

// No DOM renderer is installed: capture what the hook hands to React instead.
const uses = vi.hoisted(() => ({ subscribe: null as null | ((l: () => void) => () => void), snapshot: null as null | (() => unknown) }));
vi.mock("react", () => ({
  useSyncExternalStore: (subscribe: (l: () => void) => () => void, snapshot: () => unknown) => {
    uses.subscribe = subscribe;
    uses.snapshot = snapshot;
    return snapshot();
  },
}));

const BUILD = `on: workflow_call
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: echo lint
  test:
    needs: lint
    runs-on: ubuntu-latest
    steps:
      - run: echo test
  pkg:
    runs-on: ubuntu-latest
    steps:
      - run: echo pkg
`;
const DEPLOY = `on: workflow_call
jobs:
  ship:
    runs-on: ubuntu-latest
    steps:
      - run: echo ship
`;
const ENTRY = `on: push
jobs:
  call:
    uses: acme/app/.github/workflows/build.yml@ci
`;
const B = "ci:.github/workflows/build.yml";
const D = "ci:.github/workflows/deploy.yml";
const E = "master:.github/workflows/main.yml";
const n = (fk: string, job: string) => `${fk}#${job}`;

const tree = (baseHead = "a".repeat(40), build = BUILD): CiTree => ({
  baseHead,
  defaultBranch: "master",
  layout: null,
  skipped: [],
  files: [
    { branch: "ci", path: ".github/workflows/build.yml", text: build, oid: "1" },
    { branch: "ci", path: ".github/workflows/deploy.yml", text: DEPLOY, oid: "2" },
    { branch: "master", path: ".github/workflows/main.yml", text: ENTRY, oid: "3" },
  ],
});

const make = (canWrite = true) => {
  const s = createEditorStore({ owner: "acme", repo: "app", canWrite });
  s.load(tree(), { restore: false });
  return s;
};

const changedLines = (a: string, b: string) => {
  const x = a.split("\n"), y = b.split("\n");
  return { removed: x.filter((l) => !y.includes(l)), added: y.filter((l) => !x.includes(l)) };
};

let mem: Map<string, string>;
beforeEach(() => {
  mem = new Map();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("editor store", () => {
  it("connect changes exactly one needs line", () => {
    const s = make();
    expect(s.connect(n(B, "test"), n(B, "pkg"))).toEqual({ ok: true });
    const [c] = s.changedFiles();
    expect(s.changedFiles()).toHaveLength(1);
    expect(changedLines(c!.before, c!.after!)).toEqual({ removed: [], added: ["    needs: test"] });
    expect(s.dirty()).toBe(true);
  });

  it("rejects cross-file, read-only and self connect", () => {
    const s = make();
    expect(s.connect(n(B, "lint"), n(D, "ship"))).toEqual({ ok: false, error: expect.stringMatching(/same file/) });
    expect(s.connect(n(B, "lint"), n(E, "call"))).toEqual({ ok: false, error: expect.stringMatching(/read-only/) });
    expect(s.connect(n(E, "call"), n(E, "call"))).toEqual({ ok: false, error: expect.stringMatching(/read-only/) });
    expect(s.connect(n(B, "lint"), n(B, "lint"))).toMatchObject({ ok: false });
    expect(s.changedFiles()).toEqual([]);
    expect(s.getState().error).toBeTruthy();
  });

  it("rejects a cycle with the cycle ids highlighted", () => {
    const s = make();
    const r = s.connect(n(B, "test"), n(B, "lint"));
    expect(r.ok).toBe(false);
    const cycle = !r.ok ? r.cycle : undefined;
    expect(new Set(cycle)).toEqual(new Set([n(B, "lint"), n(B, "test")]));
    expect(s.getState().error).toBe("Edge test → lint rejected: cycle lint → test → lint");
    expect(s.getState().highlight).toEqual(new Set(cycle));
    expect(s.changedFiles()).toEqual([]);
    s.clearError();
    expect(s.getState().highlight.size).toBe(0);
    expect(s.getState().error).toBeUndefined();
  });

  it("disconnect of the last dependency removes the needs line", () => {
    const s = make();
    expect(s.disconnect(n(B, "lint"), n(B, "test"))).toEqual({ ok: true });
    const [c] = s.changedFiles();
    expect(changedLines(c!.before, c!.after!)).toEqual({ removed: ["    needs: lint"], added: [] });
  });

  it("rejects cross-file and read-only disconnect", () => {
    const s = make();
    expect(s.disconnect(n(D, "lint"), n(B, "test"))).toEqual({ ok: false, error: expect.stringMatching(/same file/) });
    expect(s.disconnect(n(E, "x"), n(E, "call"))).toEqual({ ok: false, error: expect.stringMatching(/read-only/) });
    expect(s.changedFiles()).toEqual([]);
  });

  it("addJob and deleteJob update changedFiles", () => {
    const s = make();
    expect(s.addJob(D, "smoke")).toEqual({ ok: true });
    expect(s.changedFiles().map((c) => c.path)).toEqual([".github/workflows/deploy.yml"]);
    expect(s.changedFiles()[0]!.after).toContain("  smoke:\n");
    expect(s.addJob(D, "smoke")).toMatchObject({ ok: false, error: "job smoke already exists" });

    s.select({ fileKey: B, nodeId: n(B, "lint") });
    s.move(n(B, "lint"), 5, 5);
    s.move(n(B, "pkg"), 6, 6);
    expect(s.deleteJob(n(B, "lint"))).toEqual({ ok: true });
    expect(s.getState().selection).toEqual({ fileKey: B });
    expect(s.layout().nodes).toEqual({ [n(B, "pkg")]: { x: 6, y: 6 } });
    const build = s.changedFiles().find((c) => c.path.endsWith("build.yml"))!;
    expect(build.after).not.toContain("lint");
    expect(s.changedFiles()).toHaveLength(2);
  });

  it("setField no-op leaves changedFiles empty; a real change is reported", () => {
    const s = make();
    expect(s.setField(n(B, "lint"), "runs-on", "ubuntu-latest")).toEqual({ ok: true });
    expect(s.changedFiles()).toEqual([]);
    expect(s.dirty()).toBe(false);
    expect(s.setField(n(B, "lint"), "name", "Lint")).toEqual({ ok: true });
    expect(s.changedFiles()).toHaveLength(1);
  });

  it("setText edits ci files only and move updates the layout", () => {
    const s = make();
    expect(s.setText(E, "x")).toMatchObject({ ok: false });
    expect(s.setText(B, "jobs: [")).toEqual({ ok: true });
    expect(s.changedFiles()[0]!.after).toBe("jobs: [");
    s.move(n(B, "lint"), 10, 20);
    s.move(B, 1, 2);
    expect(s.layout()).toEqual({ v: 1, nodes: { [n(B, "lint")]: { x: 10, y: 20 } }, groups: { [B]: { x: 1, y: 2 } } });
  });

  it("setText: a manual cycle is a validateWorkflow issue (A3), a parse error keeps the text verbatim", () => {
    const s = make();
    const cyclic = BUILD.replace("  lint:\n", "  lint:\n    needs: test\n");
    expect(s.setText(B, cyclic)).toEqual({ ok: true });
    expect(validateWorkflow("build.yml", s.getState().texts[B]!).map((i) => i.message)).toContain("needs cycle: lint → test → lint");
    const broken = BUILD.replace("  pkg:\n", "  pkg: [\n");
    expect(s.setText(B, broken)).toEqual({ ok: true });
    expect(s.getState().texts[B]).toBe(broken);
    expect(s.changedFiles()[0]!.after).toBe(broken);
    expect(validateWorkflow("build.yml", broken)).toHaveLength(1);
  });

  it("notifies subscribers on change", () => {
    const s = make();
    const l = vi.fn();
    const off = s.subscribe(l);
    s.addJob(B, "x");
    off();
    s.addJob(B, "y");
    expect(l).toHaveBeenCalledTimes(1);
  });

  it("round-trips changed texts through sessionStorage", () => {
    const s = make();
    s.addJob(B, "extra");
    const saved = JSON.parse(mem.get("gk:editor:acme/app")!);
    expect(saved).toEqual({ baseHead: "a".repeat(40), texts: { [B]: s.getState().texts[B] } });

    const same = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    same.load(tree(), { restore: true });
    expect(same.getState().texts[B]).toContain("extra:");
    expect(same.getState().restoredFromOlderBase).toBe(false);

    const fresh = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    fresh.load(tree(), { restore: false });
    expect(fresh.dirty()).toBe(false);

    const newer = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    newer.load(tree("b".repeat(40)), { restore: true });
    expect(newer.getState().texts[B]).toContain("extra:");
    expect(newer.getState().restoredFromOlderBase).toBe(true);
    newer.setField(n(B, "lint"), "name", "L");
    expect(JSON.parse(mem.get("gk:editor:acme/app")!).baseHead).toBe("a".repeat(40)); // still the base the edits came from

    // reverting every restored edit rebases the session onto the current HEAD
    newer.setText(B, BUILD);
    expect(newer.dirty()).toBe(false);
    expect(newer.getState().restoredFromOlderBase).toBe(false);
    newer.addJob(B, "later");
    expect(JSON.parse(mem.get("gk:editor:acme/app")!).baseHead).toBe("b".repeat(40));
    expect(newer.getState().restoredFromOlderBase).toBe(false);

    newer.reset(tree("c".repeat(40)));
    expect(mem.has("gk:editor:acme/app")).toBe(false);
    expect(newer.dirty()).toBe(false);
    expect(newer.getState().restoredFromOlderBase).toBe(false);
  });

  it("rebase takes the fresh tree as base, keeps positions and persists the rebased edits", () => {
    const s = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    s.load(tree(), { restore: false });
    s.move(n(B, "lint"), 1, 2);
    s.setPinned(true);
    const head = "b".repeat(40), upstream = BUILD.replace("echo pkg", "echo pkg2");
    s.rebase(tree(head, upstream), { [B]: upstream + "# mine\n", [E]: "ignored", "ci:gone.yml": "ignored" });
    const st = s.getState();
    expect(st.tree!.baseHead).toBe(head);
    expect(st.original[B]).toBe(upstream);
    expect(st.texts[B]).toBe(upstream + "# mine\n");
    expect(st.texts[E]).toBe(ENTRY);
    expect(st.positions.nodes[n(B, "lint")]).toEqual({ x: 1, y: 2 });
    expect(st.pinned).toBe(true);
    expect(st.restoredFromOlderBase).toBe(false);
    expect(s.editBase()).toBe(head);
    expect(JSON.parse(mem.get("gk:editor:acme/app")!)).toEqual({ baseHead: head, texts: { [B]: upstream + "# mine\n" } });
  });

  it("keeps open rebase conflicts across graph edits and session restore until resolved", () => {
    const head = "b".repeat(40), upstream = BUILD.replace("echo lint", "echo theirs"), mine = BUILD.replace("echo lint", "echo mine");
    const s = make();
    s.rebase(tree(head, upstream), { [B]: mine }, [{ path: ".github/workflows/build.yml", conflict: "overlap", base: BUILD }]);
    const conflict = { path: ".github/workflows/build.yml", conflict: "overlap", base: BUILD };
    expect(JSON.parse(mem.get("gk:editor:acme/app")!)).toEqual({ baseHead: head, texts: { [B]: mine }, conflicts: [conflict] });
    // a graph edit is not a resolution
    s.setField(n(B, "pkg"), "name", "P");
    expect(s.getState().conflicts).toEqual([conflict]);

    const again = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    again.load(tree(head, upstream), { restore: true });
    expect(again.getState().conflicts).toEqual([conflict]);
    expect(again.getState().texts[B]).toBe(s.getState().texts[B]);
    // older base on restore: conflicts stay next to the rebase request
    const newer = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    newer.load(tree("c".repeat(40), upstream), { restore: true });
    expect(newer.getState()).toMatchObject({ restoredFromOlderBase: true, conflicts: [conflict] });

    // the YAML tab resolves it, and so does "Keep my text"
    again.setText(B, again.getState().texts[B] + "# merged\n");
    expect(again.getState().conflicts).toEqual([]);
    expect(JSON.parse(mem.get("gk:editor:acme/app")!).conflicts).toBeUndefined();
    s.keepConflicts();
    expect(s.getState().conflicts).toEqual([]);
  });

  it("drops a conflict once its file is back at the upstream text", () => {
    const s = make();
    s.rebase(tree("b".repeat(40)), { [B]: BUILD + "# mine\n" }, [{ path: ".github/workflows/build.yml", conflict: "overlap", base: BUILD }]);
    s.deleteJob(n(B, "pkg"));
    expect(s.getState().conflicts).toHaveLength(1);
    s.setText(D, DEPLOY + "# other\n");
    expect(s.getState().conflicts).toHaveLength(1);
    s.setText(B, BUILD);
    expect(s.getState().conflicts).toEqual([]);
    // a rebase result already at the upstream text (emptied file deleted upstream) is no conflict either
    s.rebase(tree("c".repeat(40)), { [B]: BUILD }, [{ path: ".github/workflows/build.yml", conflict: "deleted", base: BUILD }]);
    expect(s.getState().conflicts).toEqual([]);
  });

  it("puts back an edited file deleted upstream as a new file on restore", () => {
    const head = "b".repeat(40), gone = "ci:.github/workflows/gone.yml";
    const conflict = { path: ".github/workflows/gone.yml", conflict: "deleted", base: "x: 1\n" };
    mem.set("gk:editor:acme/app", JSON.stringify({ baseHead: head, texts: { [gone]: "x: 2\n", "ci:../evil.yml": "x", "ci:.github/workflows/big.yml": "x" }, conflicts: [conflict, { path: 1 }] }));
    const s = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    s.load({ ...tree(head), skipped: ["ci:.github/workflows/big.yml"] }, { restore: true });
    const st = s.getState();
    expect(st.tree!.files.map((f) => f.path)).toEqual([".github/workflows/build.yml", ".github/workflows/deploy.yml", ".github/workflows/main.yml", ".github/workflows/gone.yml"]);
    expect(st.original[gone]).toBe("");
    expect(st.texts[gone]).toBe("x: 2\n");
    expect(st.conflicts).toEqual([conflict]);
    expect(s.changedFiles()).toEqual([{ branch: "ci", path: ".github/workflows/gone.yml", before: "", after: "x: 2\n" }]);
  });

  it("drops saved state when edits are reverted and ignores garbage", () => {
    const s = make();
    s.setField(n(B, "lint"), "name", "L");
    s.setField(n(B, "lint"), "name", "");
    expect(mem.size).toBe(0);
    mem.set("gk:editor:acme/app", "{not json");
    s.load(tree(), { restore: true });
    expect(s.dirty()).toBe(false);
  });

  it("canWrite=false blocks every mutation", () => {
    const s = make(false);
    const results = [
      s.connect(n(B, "test"), n(B, "pkg")),
      s.disconnect(n(B, "lint"), n(B, "test")),
      s.setField(n(B, "lint"), "name", "x"),
      s.addJob(B, "x"),
      s.deleteJob(n(B, "pkg")),
      s.setText(B, "x"),
      s.move(B, 1, 1),
    ];
    for (const r of results) expect(r).toEqual({ ok: false, error: "write access required" });
    expect(s.changedFiles()).toEqual([]);
    expect(s.layout()).toEqual({ v: 1, groups: {}, nodes: {} });
    expect(mem.size).toBe(0);
  });
});

describe("layout", () => {
  const J = ".github/ci-graph.json";
  const json = (s: ReturnType<typeof make>) => s.changedFiles().find((f) => f.path === J);
  const withLayout = (layout: string) => {
    const s = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    s.load({ ...tree(), layout }, { restore: false });
    return s;
  };

  it("serialization is byte-stable: sorted keys, 2-space indent, trailing newline", () => {
    const a = serializeLayout({ v: 1, nodes: { b: { y: 2, x: 1 }, a: { x: 3, y: 4 } }, groups: { z: { x: 0, y: 0 } } });
    expect(a).toBe('{\n  "groups": {\n    "z": {\n      "x": 0,\n      "y": 0\n    }\n  },\n  "nodes": {\n    "a": {\n      "x": 3,\n      "y": 4\n    },\n    "b": {\n      "x": 1,\n      "y": 2\n    }\n  },\n  "v": 1\n}\n');
    expect(serializeLayout(parseLayout(a)!)).toBe(a);
  });

  it("parseLayout keeps only valid entries and rejects other versions", () => {
    expect(parseLayout('{"v":1,"nodes":{"a":{"x":1,"y":2},"b":{"x":"1","y":2},"c":null}}')).toEqual({ v: 1, groups: {}, nodes: { a: { x: 1, y: 2 } } });
    expect(parseLayout('{"v":2,"groups":{},"nodes":{}}')).toBeNull();
    expect(parseLayout("{")).toBeNull();
  });

  it("Pin off: no ci-graph.json in changedFiles", () => {
    const s = make();
    s.move(n(B, "lint"), 1, 2);
    expect(s.changedFiles()).toEqual([]);
  });

  it("Pin on: writes every existing group and job, before is empty for a new file", () => {
    const s = make();
    s.move(n(B, "lint"), 1, 2);
    expect(s.setPinned(true)).toEqual({ ok: true });
    const f = json(s)!;
    expect(f.before).toBe("");
    const l = parseLayout(f.after)!;
    expect(serializeLayout(l)).toBe(f.after);
    expect(Object.keys(l.groups).sort()).toEqual([D, E, B].sort());
    expect(Object.keys(l.nodes).sort()).toEqual([n(B, "lint"), n(B, "pkg"), n(B, "test"), n(D, "ship"), n(E, "call")].sort());
    expect(l.nodes[n(B, "lint")]).toEqual({ x: 1, y: 2 });
    expect(s.dirty()).toBe(true);
    s.setPinned(false);
    expect(s.changedFiles()).toEqual([]);
  });

  it("Pin on: moves, addJob and fractional positions update the json", () => {
    const s = make();
    s.setPinned(true);
    const first = json(s)!.after;
    s.move(n(B, "lint"), 40.4, 50.6);
    expect(parseLayout(json(s)!.after)!.nodes[n(B, "lint")]).toEqual({ x: 40, y: 51 });
    s.move(B, 300, 400);
    expect(parseLayout(json(s)!.after)!.groups[B]).toEqual({ x: 300, y: 400 });
    s.addJob(B, "sign");
    expect(parseLayout(json(s)!.after)!.nodes[n(B, "sign")]).toBeDefined();
    expect(json(s)!.after).not.toBe(first);
  });

  it("existing file is the starting layout, stale entries are dropped, new nodes are auto-placed", () => {
    const s = withLayout(JSON.stringify({ v: 1, groups: { "ci:.github/workflows/gone.yml": { x: 9, y: 9 } }, nodes: { [n(B, "lint")]: { x: 7, y: 8 }, [n(B, "gone")]: { x: 1, y: 1 } } }));
    expect(s.layout().nodes[n(B, "lint")]).toEqual({ x: 7, y: 8 });
    s.setPinned(true);
    const l = parseLayout(json(s)!.after)!;
    expect(l.groups["ci:.github/workflows/gone.yml"]).toBeUndefined();
    expect(l.nodes[n(B, "gone")]).toBeUndefined();
    expect(l.nodes[n(B, "lint")]).toEqual({ x: 7, y: 8 });
    expect(l.nodes[n(B, "pkg")]).toBeDefined();
  });

  it("Pin on with positions equal to the existing file: no change", () => {
    const s = make();
    s.setPinned(true);
    const s2 = withLayout(json(s)!.after!);
    s2.setPinned(true);
    expect(s2.changedFiles()).toEqual([]);
    expect(s2.dirty()).toBe(false);
  });

  it("autoLayout drops positions, including the pinned file's", () => {
    const s = withLayout(JSON.stringify({ v: 1, groups: { [B]: { x: 500, y: 500 } }, nodes: { [n(B, "lint")]: { x: 7, y: 8 } } }));
    expect(s.autoLayout()).toEqual({ ok: true });
    expect(s.layout()).toEqual({ v: 1, groups: {}, nodes: {} });
    s.setPinned(true);
    expect(parseLayout(json(s)!.after)!.nodes[n(B, "lint")]).not.toEqual({ x: 7, y: 8 });
  });

  it("setPinned needs write access", () => {
    const s = make(false);
    expect(s.setPinned(true)).toMatchObject({ ok: false });
    expect(s.changedFiles()).toEqual([]);
  });
});

describe("useEditor", () => {
  it("returns the selected field, notifies on change and stays stable on unrelated changes", () => {
    const s = make();
    expect(useEditor(s)).toBe(s.getState());
    expect(useEditor(s, (st) => st.texts)).toBe(s.getState().texts);
    const l = vi.fn();
    const off = uses.subscribe!(l);
    const before = uses.snapshot!();
    s.select({ fileKey: B });
    expect(l).toHaveBeenCalledTimes(1);
    expect(uses.snapshot!()).toBe(before); // texts untouched: React skips the re-render
    s.addJob(B, "x");
    expect(l).toHaveBeenCalledTimes(2);
    expect(uses.snapshot!()).not.toBe(before);
    expect(uses.snapshot!()).toBe(s.getState().texts);
    off();
  });

  describe("files and entry branches", () => {
    const multi = (): CiTree => ({
      baseHead: "a".repeat(40),
      defaultBranch: "master",
      heads: { ci: "a".repeat(40), master: "m".repeat(40) },
      layout: null,
      skipped: [],
      files: [
        { branch: "ci", path: ".github/workflows/build.yml", text: "on: workflow_call\njobs:\n  b:\n    runs-on: u\n    steps:\n      - run: x\n", oid: "1" },
        { branch: "master", path: ".github/workflows/checks.yml", text: "on: push\njobs:\n  ci:\n    uses: acme/app/.github/workflows/build.yml@ci\n", oid: "2" },
        { branch: "release", path: ".github/workflows/checks.yml", text: "on: push\njobs:\n  ci:\n    uses: x/y/z.yml@ci\n", oid: "3" },
      ],
    });
    const mk = () => {
      const s = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
      s.load(multi(), { restore: false });
      return s;
    };
    const M = "master:.github/workflows/checks.yml";

    it("edits entry files of writable branches only", () => {
      const s = mk();
      expect(s.setOn(M, { push: { branches: ["master"] } }).ok).toBe(true);
      expect(s.changedFiles().map((f) => [f.branch, f.path])).toEqual([["master", ".github/workflows/checks.yml"]]);
      // release has no head in the tree: not writable
      expect(s.setOn("release:.github/workflows/checks.yml", { push: null })).toMatchObject({ ok: false, error: expect.stringMatching(/read-only/) });
    });

    it("adds, deletes and restores files", () => {
      const s = mk();
      expect(s.addFile("ci", ".github/workflows/new.yml", "on: workflow_call\njobs: {}\n").ok).toBe(true);
      expect(s.addFile("ci", ".github/workflows/new.yml", "x").ok).toBe(false);
      expect(s.addFile("feature", ".github/workflows/x.yml", "x").ok).toBe(false);
      expect(s.changedFiles()).toEqual([{ branch: "ci", path: ".github/workflows/new.yml", before: "", after: "on: workflow_call\njobs: {}\n" }]);
      s.deleteFile("ci:.github/workflows/new.yml");
      expect(s.changedFiles()).toEqual([]);
      expect(s.getState().tree!.files).toHaveLength(3);
      s.deleteFile(M);
      expect(s.changedFiles()).toEqual([{ branch: "master", path: ".github/workflows/checks.yml", before: multi().files[1]!.text, after: null }]);
      expect(s.setOn(M, {}).ok).toBe(false);
      s.restoreFile(M);
      expect(s.changedFiles()).toEqual([]);
      // edits made before a delete come back with restore
      s.setOn(M, { workflow_dispatch: null });
      s.deleteFile(M);
      expect(s.changedFiles()[0]!.after).toBeNull();
      s.restoreFile(M);
      expect(s.changedFiles()[0]!.after).toContain("workflow_dispatch");
    });

    it("persists new files and deletions with per-branch heads", () => {
      const mem = new Map<string, string>();
      vi.stubGlobal("sessionStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
      const s = mk();
      s.addFile("master", ".github/workflows/build.yml", "on: workflow_dispatch\njobs: {}\n");
      s.deleteFile("ci:.github/workflows/build.yml");
      const again = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
      again.load(multi(), { restore: true });
      expect(again.changedFiles().map((f) => [f.branch, f.path, f.after === null])).toEqual([
        ["ci", ".github/workflows/build.yml", true],
        ["master", ".github/workflows/build.yml", false],
      ]);
      // master moved: only master's edits are on an older base
      const moved = { ...multi(), heads: { ci: "a".repeat(40), master: "n".repeat(40) } };
      const third = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
      third.load(moved, { restore: true });
      expect(third.olderBranches()).toEqual(["master"]);
      vi.unstubAllGlobals();
    });

    it("rebase of one branch keeps the other branches' edits", () => {
      const s = mk();
      s.setOn(M, { workflow_dispatch: null });
      s.setField("ci:.github/workflows/build.yml#b", "name", "B");
      const fresh = { ...multi(), baseHead: "c".repeat(40), heads: { ci: "c".repeat(40), master: "m".repeat(40) } };
      fresh.files = fresh.files.map((f) => (f.branch === "ci" ? { ...f, text: s.getState().texts["ci:.github/workflows/build.yml"]! } : f));
      s.rebase(fresh, {}, [], [], new Set(["ci"]));
      expect(s.changedFiles().map((f) => f.branch)).toEqual(["master"]);
      expect(s.getState().restoredFromOlderBase).toBe(false);
    });
  });
});
