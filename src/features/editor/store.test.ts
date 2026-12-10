import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CiTree } from "@shared/schemas";
import { createEditorStore } from "./store";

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
    expect(changedLines(c!.before, c!.after)).toEqual({ removed: [], added: ["    needs: test"] });
    expect(s.dirty()).toBe(true);
  });

  it("rejects cross-file, read-only and self connect", () => {
    const s = make();
    expect(s.connect(n(B, "lint"), n(D, "ship"))).toMatchObject({ ok: false });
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
    expect(changedLines(c!.before, c!.after)).toEqual({ removed: ["    needs: lint"], added: [] });
  });

  it("addJob and deleteJob update changedFiles", () => {
    const s = make();
    expect(s.addJob(D, "smoke")).toEqual({ ok: true });
    expect(s.changedFiles().map((c) => c.path)).toEqual([".github/workflows/deploy.yml"]);
    expect(s.changedFiles()[0]!.after).toContain("  smoke:\n");
    expect(s.addJob(D, "smoke")).toMatchObject({ ok: false, error: "job smoke already exists" });

    s.select({ fileKey: B, nodeId: n(B, "lint") });
    expect(s.deleteJob(n(B, "lint"))).toEqual({ ok: true });
    expect(s.getState().selection).toEqual({ fileKey: B });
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

    newer.reset(tree("c".repeat(40)));
    expect(mem.has("gk:editor:acme/app")).toBe(false);
    expect(newer.dirty()).toBe(false);
    expect(newer.getState().restoredFromOlderBase).toBe(false);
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
