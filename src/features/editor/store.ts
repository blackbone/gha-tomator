/**
 * Editor state: texts of the loaded workflow files, graph operations that patch them in place,
 * layout positions and selection. Plain TS store + `useSyncExternalStore` hook.
 */
import { useSyncExternalStore } from "react";
import type { CiTree } from "@shared/schemas";
import * as wf from "@shared/yaml/workflow";
import { cycleIfConnect, cycleMessage } from "@shared/yaml/validate";
import type { Conflict } from "./publish-lib";
import { buildGraph, CI, fileKey, LAYOUT_PATH, layoutOf, nodeId, parseLayout, serializeLayout, splitNode, type Layout } from "./model";

export type EditorState = {
  tree: CiTree | null;
  original: Record<string, string>;
  /** Current text of every loaded file; only `ci` files are ever changed. */
  texts: Record<string, string>;
  positions: Layout;
  /** "Pin layout": publish writes the current positions to `ci:.github/ci-graph.json`. */
  pinned: boolean;
  selection: { fileKey?: string; nodeId?: string };
  error?: string;
  highlight: Set<string>;
  /** Edits restored from sessionStorage were made against an older `ci` HEAD: publish must rebase them. */
  restoredFromOlderBase: boolean;
  /** Unresolved rebase conflicts: Write stays blocked until the YAML tab changes the file or the user keeps their text. */
  conflicts: Conflict[];
};
export type OpResult = { ok: true } | { ok: false; error: string; cycle?: string[] };
export type ChangedFile = { path: string; before: string; after: string };
type Saved = { baseHead: string | null; texts: Record<string, string>; conflicts?: Conflict[] };

const OK: OpResult = { ok: true };
const NO_HIGHLIGHT = new Set<string>();
/** A ci workflow file key that may be put back as a new file when missing from the tree (the server allows the same paths). */
const WORKFLOW_KEY = new RegExp(`^${CI}:\\.github/workflows/[\\w.-]+\\.ya?ml$`);
/** Conflicts whose file still differs from upstream: one back at the upstream text has nothing left to conflict. */
const openConflicts = (conflicts: Conflict[], texts: Record<string, string>, original: Record<string, string>) =>
  conflicts.filter((c) => {
    const k = fileKey({ branch: CI, path: c.path });
    return texts[k] !== original[k];
  });
const emptyLayout = (): Layout => ({ v: 1, groups: {}, nodes: {} });
const storage = (): Storage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined; // storage disabled by the browser
  }
};

function readSaved(key: string): Saved | null {
  try {
    const j = JSON.parse(storage()?.getItem(key) ?? "null");
    if (!j || typeof j !== "object" || !j.texts || typeof j.texts !== "object") return null;
    const texts = Object.fromEntries(Object.entries(j.texts).filter((e): e is [string, string] => typeof e[1] === "string"));
    const conflicts = (Array.isArray(j.conflicts) ? j.conflicts : []).filter(
      (c: Conflict) => c && typeof c.path === "string" && (c.conflict === "deleted" || c.conflict === "overlap") && (c.base === null || typeof c.base === "string"),
    );
    return { baseHead: typeof j.baseHead === "string" ? j.baseHead : null, texts, conflicts };
  } catch {
    return null;
  }
}

export function createEditorStore({ owner, repo, canWrite }: { owner: string; repo: string; canWrite: boolean }) {
  const key = `gk:editor:${owner}/${repo}`;
  const listeners = new Set<() => void>();
  let s: EditorState = { tree: null, original: {}, texts: {}, positions: emptyLayout(), pinned: false, selection: {}, highlight: NO_HIGHLIGHT, restoredFromOlderBase: false, conflicts: [] };
  /** `ci` HEAD the current edits are based on (older than `tree.baseHead` after an older-base restore). */
  let editBase: string | null = null;
  let changedCache: { texts: Record<string, string>; positions: Layout; pinned: boolean; out: ChangedFile[] } | null = null;

  const set = (patch: Partial<EditorState>) => {
    s = { ...s, ...patch };
    for (const l of listeners) l();
  };
  const fail = (error: string, cycle?: string[]): OpResult => {
    set({ error, highlight: cycle ? new Set(cycle) : NO_HIGHLIGHT });
    return cycle ? { ok: false, error, cycle } : { ok: false, error };
  };
  const succeed = (patch: Partial<EditorState> = {}): OpResult => {
    set({ ...patch, error: undefined, highlight: NO_HIGHLIGHT });
    return OK;
  };

  function changedFiles(): ChangedFile[] {
    const { texts, positions, pinned, tree } = s;
    if (changedCache && changedCache.texts === texts && changedCache.positions === positions && changedCache.pinned === pinned) return changedCache.out;
    const out = (tree?.files ?? [])
      .filter((f) => f.branch === CI)
      .flatMap((f) => {
        const fk = fileKey(f);
        return s.texts[fk] !== s.original[fk] ? [{ path: f.path, before: s.original[fk]!, after: s.texts[fk]! }] : [];
      });
    if (pinned && tree) {
      // the graph as drawn: pinned positions win, everything else is auto-placed; only existing files/jobs
      const files = tree.files.map((f) => ({ ...f, text: texts[fileKey(f)]! }));
      const before = tree.layout ?? "", after = serializeLayout(layoutOf(buildGraph(files, positions, owner, repo, NO_HIGHLIGHT, false).nodes));
      if (after !== before) out.push({ path: LAYOUT_PATH, before, after });
    }
    changedCache = { texts, positions, pinned, out };
    return out;
  }

  /** Save the changed texts and open conflicts of the current state. */
  function persist() {
    const st = storage();
    if (!st) return;
    const texts = Object.fromEntries(Object.entries(s.texts).filter(([k, t]) => t !== s.original[k]));
    const saved: Saved = { baseHead: editBase, texts, ...(s.conflicts.length && { conflicts: s.conflicts }) };
    try {
      if (Object.keys(texts).length) st.setItem(key, JSON.stringify(saved));
      else st.removeItem(key);
    } catch {
      // quota exceeded: edits stay in memory only
    }
  }

  /** Common checks of every mutation; returns an error message or null. */
  function denied(fk?: string): string | null {
    if (!canWrite) return "write access required";
    if (fk === undefined) return null;
    if (!(fk in s.texts)) return `unknown file ${fk}`;
    if (!fk.startsWith(`${CI}:`)) return "read-only file: only ci workflows can be edited";
    return null;
  }

  /** `resolve`: the edit resolves the file's conflict (YAML tab); graph edits keep it open. */
  function writeText(fk: string, text: string, patch: Partial<EditorState>, resolve: boolean): OpResult {
    if (text === s.texts[fk]) return succeed(patch);
    const texts = { ...s.texts, [fk]: text };
    // every restored edit reverted: new edits are based on the current HEAD
    if (Object.entries(texts).every(([k, t]) => t === s.original[k])) editBase = s.tree?.baseHead ?? null;
    const conflicts = openConflicts(resolve ? s.conflicts.filter((c) => fileKey({ branch: CI, path: c.path }) !== fk) : s.conflicts, texts, s.original);
    const r = succeed({ ...patch, texts, conflicts, restoredFromOlderBase: editBase !== (s.tree?.baseHead ?? null) });
    persist();
    return r;
  }

  /** Apply a text patch to one editable file; `PatchError` (and anything else) becomes a failed result. */
  function patch(fk: string, fn: (text: string) => string, extra: Partial<EditorState> = {}, resolve = false): OpResult {
    const d = denied(fk);
    if (d) return fail(d);
    try {
      return writeText(fk, fn(s.texts[fk]!), extra, resolve);
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  }

  function jobsOf(fk: string) {
    const p = wf.parseWorkflow(s.texts[fk]!);
    return p.ok ? p.jobs : null;
  }

  function load(tree: CiTree, { restore }: { restore: boolean }) {
    const saved = restore ? readSaved(key) : null;
    const files = [...tree.files];
    const original = Object.fromEntries(files.map((f) => [fileKey(f), f.text]));
    const texts = { ...original };
    editBase = tree.baseHead;
    let older = false;
    if (saved) {
      for (const [fk, t] of Object.entries(saved.texts)) {
        const path = fk.slice(CI.length + 1);
        // an edited file deleted upstream (kept as a conflict or by "Keep my text"): put it back as a new file, as the rebase did
        if (!(fk in original) && WORKFLOW_KEY.test(fk) && !tree.skipped.includes(fk)) {
          files.push({ branch: CI, path, text: "", oid: "" });
          original[fk] = "";
        }
        if (fk in original && fk.startsWith(`${CI}:`) && t !== original[fk]) texts[fk] = t;
      }
      if (Object.keys(texts).some((k) => texts[k] !== original[k]) && saved.baseHead !== tree.baseHead) {
        editBase = saved.baseHead;
        older = true;
      }
    }
    const conflicts = openConflicts(saved?.conflicts ?? [], texts, original);
    const t = files.length === tree.files.length ? tree : { ...tree, files };
    set({ tree: t, original, texts, positions: parseLayout(tree.layout) ?? emptyLayout(), pinned: false, selection: {}, error: undefined, highlight: NO_HIGHLIGHT, restoredFromOlderBase: older, conflicts });
    return OK;
  }

  return {
    getState: () => s,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    changedFiles,
    dirty: () => changedFiles().length > 0,
    layout: (): Layout => s.positions,

    load,
    /** `ci` HEAD the current edits were made against (≠ `tree.baseHead` while `restoredFromOlderBase`). */
    editBase: () => editBase,
    /** After a rebase: `tree` becomes the base, `edited` (file key → text) the edits on top of it, `conflicts` the files left to resolve; positions and pin stay. */
    rebase(tree: CiTree, edited: Record<string, string>, conflicts: Conflict[] = []) {
      const original = Object.fromEntries(tree.files.map((f) => [fileKey(f), f.text]));
      const texts = { ...original };
      for (const [fk, t] of Object.entries(edited)) if (fk in original && fk.startsWith(`${CI}:`)) texts[fk] = t;
      editBase = tree.baseHead;
      set({ tree, original, texts, selection: {}, error: undefined, highlight: NO_HIGHLIGHT, restoredFromOlderBase: false, conflicts: openConflicts(conflicts, texts, original) });
      persist();
      return OK;
    },
    /** "Keep my text": the user's text of every conflicting file wins over upstream. */
    keepConflicts() {
      set({ conflicts: [] });
      persist();
    },
    /** After publish: take the fresh tree as the new base and drop saved edits. */
    reset(tree: CiTree) {
      try {
        storage()?.removeItem(key);
      } catch {
        // storage unavailable: nothing to drop
      }
      return load(tree, { restore: false });
    },

    /** Draw source → target: target gets `needs: source`. */
    connect(source: string, target: string): OpResult {
      const a = splitNode(source), b = splitNode(target);
      const d = denied(b.fk);
      if (d) return fail(d);
      if (a.fk !== b.fk) return fail("jobs can only be connected inside the same file");
      if (a.job === b.job) return fail("a job cannot need itself");
      const jobs = jobsOf(b.fk);
      const t = jobs?.find((j) => j.id === b.job);
      if (!jobs || !t || !jobs.some((j) => j.id === a.job)) return fail(`job not found in ${b.fk}`);
      if (t.needs.includes(a.job)) return succeed();
      const cycle = cycleIfConnect(jobs, a.job, b.job);
      if (cycle) return fail(cycleMessage(a.job, b.job, cycle), [...new Set(cycle)].map((j) => nodeId(b.fk, j)));
      return patch(b.fk, (text) => wf.setNeeds(text, b.job, [...t.needs, a.job]));
    },
    disconnect(source: string, target: string): OpResult {
      const a = splitNode(source), b = splitNode(target);
      const d = denied(b.fk);
      if (d) return fail(d);
      if (a.fk !== b.fk) return fail("jobs can only be connected inside the same file");
      const t = jobsOf(b.fk)?.find((j) => j.id === b.job);
      if (!t) return fail(`job ${b.job} not found`);
      return patch(b.fk, (text) => wf.setNeeds(text, b.job, t.needs.filter((n) => n !== a.job)));
    },
    setField(id: string, field: wf.EditField, value: string): OpResult {
      const { fk, job } = splitNode(id);
      return patch(fk, (text) => wf.setField(text, job, field, value));
    },
    addJob(fk: string, id: string, runsOn?: string): OpResult {
      return patch(fk, (text) => wf.addJob(text, id, runsOn));
    },
    deleteJob(id: string): OpResult {
      const { fk, job } = splitNode(id);
      const { [id]: _, ...nodes } = s.positions.nodes;
      const extra: Partial<EditorState> = { positions: { ...s.positions, nodes } };
      if (s.selection.nodeId === id) extra.selection = { fileKey: fk };
      return patch(fk, (text) => wf.deleteJob(text, job), extra);
    },
    /** YAML tab: replace the whole text (may be invalid YAML; the graph shows the parse error). */
    setText(fk: string, text: string): OpResult {
      return patch(fk, () => text, {}, true);
    },
    /** Move a job node (`fileKey#job`) or a file group (`fileKey`). */
    move(id: string, x: number, y: number): OpResult {
      const d = denied();
      if (d) return fail(d);
      const p = s.positions;
      const positions = id.includes("#") ? { ...p, nodes: { ...p.nodes, [id]: { x, y } } } : { ...p, groups: { ...p.groups, [id]: { x, y } } };
      return succeed({ positions });
    },
    /** Drop all positions (pinned file included): every node is placed by dagre again. */
    autoLayout(): OpResult {
      return succeed({ positions: emptyLayout() });
    },
    setPinned(pinned: boolean): OpResult {
      const d = denied();
      if (d) return fail(d);
      return succeed({ pinned });
    },
    select(selection: EditorState["selection"]) {
      set({ selection });
    },
    clearError() {
      set({ error: undefined, highlight: NO_HIGHLIGHT });
    },
  };
}

export type EditorStore = ReturnType<typeof createEditorStore>;

/** Subscribe a component to the store. `select` must return a stable value (state field, not a new object). */
export function useEditor<T = EditorState>(store: EditorStore, select: (s: EditorState) => T = (s) => s as T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
