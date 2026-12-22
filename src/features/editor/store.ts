/**
 * Editor state: texts of the loaded workflow files, graph operations that patch them in place,
 * layout positions and selection. Plain TS store + `useSyncExternalStore` hook.
 */
import { useSyncExternalStore } from "react";
import type { CiTree } from "@shared/schemas";
import * as wf from "@shared/yaml/workflow";
import { cycleIfConnect, cycleMessage } from "@shared/yaml/validate";
import type { Conflict } from "./publish-lib";
import { buildGraph, CI, fileKey, LAYOUT_PATH, layoutOf, nodeId, parseLayout, serializeLayout, splitNode, type Layout, type Level } from "./model";

export type EditorState = {
  tree: CiTree | null;
  original: Record<string, string>;
  /** Current text of every loaded file; only files of writable branches (ci, default, release) are ever changed. */
  texts: Record<string, string>;
  /** File keys marked for deletion by the next write of their branch. */
  deleted: Set<string>;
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
  /** Graph window breadcrumbs past the repo graph: opened external `uses`, deepest last (spec §6.3 item 11). */
  external: Level[];
  /** Selected node of the deepest external level. */
  extNode?: string;
};
export type OpResult = { ok: true } | { ok: false; error: string; cycle?: string[] };
/** `before` "" = new file; `after` null = deleted. */
export type ChangedFile = { branch: string; path: string; before: string; after: string | null };
type Saved = { baseHead: string | null; heads?: Record<string, string | null>; texts: Record<string, string>; deleted?: string[]; conflicts?: Conflict[] };

const OK: OpResult = { ok: true };
const NO_HIGHLIGHT = new Set<string>();
/** A ci workflow file key that may be put back as a new file when missing from the tree (the server allows the same paths). */
const WORKFLOW_KEY = /^[^:]+:\.github\/workflows\/[\w.-]+\.ya?ml$/;
/** Branch of a file key (`branch:path`; refs cannot contain `:`). */
export const branchOf = (fk: string) => fk.slice(0, fk.indexOf(":"));
const conflictKey = (c: Conflict) => fileKey({ branch: c.branch ?? CI, path: c.path });
/** Branches the editor may write: ci plus the existing default/release branches of the tree. */
export const writableBranches = (tree: CiTree | null) => new Set([CI, ...Object.keys(tree?.heads ?? {})]);
const headOf = (tree: CiTree | null, b: string) => (b === CI ? (tree?.baseHead ?? null) : (tree?.heads?.[b] ?? null));
/** Conflicts whose file still differs from upstream: one back at the upstream text has nothing left to conflict. */
const openConflicts = (conflicts: Conflict[], texts: Record<string, string>, original: Record<string, string>) =>
  conflicts.filter((c) => {
    const k = conflictKey(c);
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
    const heads = j.heads && typeof j.heads === "object" ? Object.fromEntries(Object.entries(j.heads).filter((e): e is [string, string] => typeof e[1] === "string")) : undefined;
    const deleted = Array.isArray(j.deleted) ? j.deleted.filter((x: unknown): x is string => typeof x === "string") : [];
    return { baseHead: typeof j.baseHead === "string" ? j.baseHead : null, heads, texts, deleted, conflicts };
  } catch {
    return null;
  }
}

export function createEditorStore({ owner, repo, canWrite }: { owner: string; repo: string; canWrite: boolean }) {
  const key = `gk:editor:${owner}/${repo}`;
  const listeners = new Set<() => void>();
  let s: EditorState = { tree: null, original: {}, texts: {}, deleted: new Set(), positions: emptyLayout(), pinned: false, selection: {}, highlight: NO_HIGHLIGHT, restoredFromOlderBase: false, conflicts: [], external: [] };
  /** HEAD of each branch the current edits are based on (older than the tree's after an older-base restore). */
  let editBase: Record<string, string | null> = {};
  let changedCache: { texts: Record<string, string>; deleted: Set<string>; positions: Layout; pinned: boolean; out: ChangedFile[] } | null = null;
  const heads = (tree: CiTree | null) => Object.fromEntries([...writableBranches(tree)].map((b) => [b, headOf(tree, b)]));
  const dirtyBranches = (texts: Record<string, string>, original: Record<string, string>, deleted: Set<string>) =>
    new Set([...Object.keys(texts).filter((k) => texts[k] !== original[k]), ...deleted].map(branchOf));
  /** Branches with edits made on a HEAD older than the tree's: they must be rebased before writing. */
  const olderBranches = () => [...dirtyBranches(s.texts, s.original, s.deleted)].filter((b) => b in editBase && editBase[b] !== headOf(s.tree, b));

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
    const { texts, positions, pinned, tree, deleted } = s;
    if (changedCache && changedCache.texts === texts && changedCache.deleted === deleted && changedCache.positions === positions && changedCache.pinned === pinned) return changedCache.out;
    const writable = writableBranches(tree);
    const out: ChangedFile[] = (tree?.files ?? [])
      .filter((f) => writable.has(f.branch))
      .flatMap((f): ChangedFile[] => {
        const fk = fileKey(f);
        if (deleted.has(fk)) return [{ branch: f.branch, path: f.path, before: s.original[fk]!, after: null }];
        return s.texts[fk] !== s.original[fk] ? [{ branch: f.branch, path: f.path, before: s.original[fk]!, after: s.texts[fk]! }] : [];
      });
    if (pinned && tree) {
      // the graph as drawn: pinned positions win, everything else is auto-placed; only existing files/jobs
      const files = tree.files.map((f) => ({ ...f, text: texts[fileKey(f)]! }));
      const before = tree.layout ?? "", after = serializeLayout(layoutOf(buildGraph(files, positions, owner, repo, NO_HIGHLIGHT, false).nodes));
      if (after !== before) out.push({ branch: CI, path: LAYOUT_PATH, before, after });
    }
    changedCache = { texts, deleted, positions, pinned, out };
    return out;
  }

  /** Save the changed texts and open conflicts of the current state. */
  function persist() {
    const st = storage();
    if (!st) return;
    const texts = Object.fromEntries(Object.entries(s.texts).filter(([k, t]) => t !== s.original[k]));
    const saved: Saved = { baseHead: editBase[CI] ?? null, ...(Object.keys(editBase).some((b) => b !== CI) && { heads: editBase }), texts, ...(s.deleted.size && { deleted: [...s.deleted] }), ...(s.conflicts.length && { conflicts: s.conflicts }) };
    try {
      if (Object.keys(texts).length || s.deleted.size) st.setItem(key, JSON.stringify(saved));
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
    if (!writableBranches(s.tree).has(branchOf(fk))) return `read-only file: ${branchOf(fk)} is not a writable branch`;
    if (s.deleted.has(fk)) return "file is deleted: restore it first";
    return null;
  }

  /** `resolve`: the edit resolves the file's conflict (YAML tab); graph edits keep it open. */
  function writeText(fk: string, text: string, patch: Partial<EditorState>, resolve: boolean): OpResult {
    if (text === s.texts[fk] && !patch.deleted) return succeed(patch);
    const texts = { ...s.texts, [fk]: text };
    // every restored edit of a branch reverted: new edits there are based on the current HEAD
    rebaseClean(texts, s.original, patch.deleted ?? s.deleted);
    const conflicts = openConflicts(resolve ? s.conflicts.filter((c) => conflictKey(c) !== fk) : s.conflicts, texts, s.original);
    s = { ...s, texts, ...patch };
    const r = succeed({ conflicts, restoredFromOlderBase: olderBranches().length > 0 });
    persist();
    return r;
  }

  /** Branches without edits follow the tree HEAD again. */
  function rebaseClean(texts: Record<string, string>, original: Record<string, string>, deleted: Set<string>) {
    const dirty = dirtyBranches(texts, original, deleted);
    for (const b of writableBranches(s.tree)) if (!dirty.has(b)) editBase[b] = headOf(s.tree, b);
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
    const writable = writableBranches(tree);
    editBase = heads(tree);
    const deleted = new Set<string>();
    if (saved) {
      for (const [fk, t] of Object.entries(saved.texts)) {
        const branch = branchOf(fk);
        if (!writable.has(branch)) continue;
        // a new file, or an edited file deleted upstream (kept as a conflict or by "Keep my text"): put it back as a new file, as the rebase did
        if (!(fk in original) && WORKFLOW_KEY.test(fk) && !tree.skipped.includes(fk)) {
          files.push({ branch, path: fk.slice(branch.length + 1), text: "", oid: "" });
          original[fk] = "";
        }
        if (fk in original && t !== original[fk]) texts[fk] = t;
      }
      for (const fk of saved.deleted ?? []) if (fk in original && original[fk] !== "") deleted.add(fk);
      const savedHeads = saved.heads ?? { [CI]: saved.baseHead };
      for (const b of dirtyBranches(texts, original, deleted)) if (b in savedHeads && savedHeads[b] !== headOf(tree, b)) editBase[b] = savedHeads[b] ?? null;
    }
    const conflicts = openConflicts(saved?.conflicts ?? [], texts, original);
    const t = files.length === tree.files.length ? tree : { ...tree, files };
    s = { ...s, tree: t, original, texts, deleted };
    set({ positions: parseLayout(tree.layout) ?? emptyLayout(), pinned: false, selection: {}, error: undefined, highlight: NO_HIGHLIGHT, restoredFromOlderBase: olderBranches().length > 0, conflicts });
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
    /** HEAD of `branch` the current edits were made against (≠ the tree's while that branch is in `olderBranches`). */
    editBase: (branch: string = CI) => editBase[branch] ?? null,
    olderBranches,
    /**
     * After a rebase: `tree` becomes the base, `edited` (file key → text) the edits on top of it, `conflicts` the files left to resolve,
     * `deleted` the deletions still wanted; positions and pin stay. `only`: rebase just these branches, keep the others as they are.
     */
    rebase(tree: CiTree, edited: Record<string, string>, conflicts: Conflict[] = [], deleted: Iterable<string> = [], only?: Set<string>) {
      const keep = (fk: string) => !!only && !only.has(branchOf(fk));
      const inTree = new Set(tree.files.map(fileKey));
      // new files of kept branches stay; new files of rebased branches stay only when edited
      const files = [
        ...tree.files.filter((f) => !(f.oid === "" && only?.has(f.branch) && !(fileKey(f) in edited))),
        ...(s.tree?.files ?? []).filter((f) => s.original[fileKey(f)] === "" && keep(fileKey(f)) && !inTree.has(fileKey(f))),
      ];
      tree = files.length === tree.files.length && files.every((f, i) => f === tree.files[i]) ? tree : { ...tree, files };
      const original = Object.fromEntries(tree.files.map((f) => [fileKey(f), f.text]));
      const texts = { ...original };
      const writable = writableBranches(tree);
      // untouched branches carry their edits over when their file is unchanged upstream
      for (const [fk, t] of Object.entries(s.texts)) if (keep(fk) && original[fk] === s.original[fk] && fk in original) texts[fk] = t;
      for (const [fk, t] of Object.entries(edited)) if (fk in original && writable.has(branchOf(fk))) texts[fk] = t;
      const del = new Set([...deleted, ...[...s.deleted].filter(keep)].filter((fk) => fk in original && original[fk] !== ""));
      const prev = editBase;
      editBase = heads(tree);
      for (const b of Object.keys(prev)) if (only && !only.has(b) && prev[b] !== headOf(s.tree, b)) editBase[b] = prev[b]!;
      const keptConflicts = s.conflicts.filter((c) => keep(conflictKey(c)));
      s = { ...s, tree, original, texts, deleted: del };
      set({ selection: {}, error: undefined, highlight: NO_HIGHLIGHT, restoredFromOlderBase: olderBranches().length > 0, conflicts: openConflicts([...keptConflicts, ...conflicts], texts, original) });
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
    addJob(fk: string, id: string, kind?: string | wf.NewJob): OpResult {
      return patch(fk, (text) => wf.addJob(text, id, kind));
    },
    setTopField(fk: string, key: wf.TopField, value: string): OpResult {
      return patch(fk, (text) => wf.setTopField(text, key, value));
    },
    /** Comment lines above an item (`[]` = top of the file). */
    setComment(fk: string, path: wf.CommentPath, comment: string): OpResult {
      return patch(fk, (text) => wf.setComment(text, path, comment));
    },
    setOn(fk: string, on: unknown): OpResult {
      return patch(fk, (text) => wf.setOn(text, on));
    },
    setJobBlock(id: string, key: wf.BlockKey, value: unknown): OpResult {
      const { fk, job } = splitNode(id);
      return patch(fk, (text) => wf.setJobBlock(text, job, key, value));
    },
    /** New workflow file in a writable branch; the text is published with the branch's next write. */
    addFile(branch: string, path: string, text: string): OpResult {
      const fk = fileKey({ branch, path });
      if (!canWrite) return fail("write access required");
      if (!writableBranches(s.tree).has(branch)) return fail(`${branch} is not a writable branch`);
      if (!WORKFLOW_KEY.test(fk)) return fail(`${path}: only .github/workflows/<name>.yml`);
      if (fk in s.texts || s.tree?.skipped.includes(fk)) return fail(`${path} already exists in ${branch}`);
      s = { ...s, tree: { ...s.tree!, files: [...s.tree!.files, { branch, path, text: "", oid: "" }] }, original: { ...s.original, [fk]: "" } };
      return writeText(fk, text, { selection: { fileKey: fk } }, false);
    },
    /** Delete a file: a new one disappears, an existing one is marked for deletion (`restoreFile` undoes it). */
    deleteFile(fk: string): OpResult {
      const d = denied(fk);
      if (d) return fail(d);
      const { [fk]: _t, ...texts } = s.texts;
      const sel = s.selection.fileKey === fk ? { selection: {} } : {};
      if (s.original[fk] === "") {
        const { [fk]: _o, ...original } = s.original;
        s = { ...s, tree: { ...s.tree!, files: s.tree!.files.filter((f) => fileKey(f) !== fk) }, original, texts: { ...texts } };
        rebaseClean(s.texts, original, s.deleted);
        const r = succeed({ ...sel, restoredFromOlderBase: olderBranches().length > 0 });
        persist();
        return r;
      }
      // edits stay under the deletion: restore brings them back
      s = { ...s, deleted: new Set([...s.deleted, fk]) };
      rebaseClean(s.texts, s.original, s.deleted);
      const r = succeed({ ...sel, restoredFromOlderBase: olderBranches().length > 0 });
      persist();
      return r;
    },
    restoreFile(fk: string): OpResult {
      if (!s.deleted.has(fk)) return succeed();
      const deleted = new Set(s.deleted);
      deleted.delete(fk);
      s = { ...s, deleted };
      rebaseClean(s.texts, s.original, deleted);
      const r = succeed({ restoredFromOlderBase: olderBranches().length > 0 });
      persist();
      return r;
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
    /** Open an external target one level deeper. */
    openExternal(level: Level) {
      set({ external: [...s.external, level], extNode: undefined });
    },
    /** Keep the first `depth` external levels (0: back to the repo graph). */
    closeExternal(depth: number) {
      if (depth < s.external.length) set({ external: s.external.slice(0, Math.max(0, depth)), extNode: undefined });
    },
    selectExternal(extNode?: string) {
      set({ extNode });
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
