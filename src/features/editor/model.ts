import dagre from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import { parse } from "yaml";
import type { CiFile } from "@shared/schemas";
import { splitAction } from "@shared/uses";
import { parseUses, parseWorkflow, type JobInfo } from "@shared/yaml/workflow";
import type { UsesSource } from "@/api/types";
import type { Live } from "./live";

export const CI = "ci";
export const fileKey = (f: { branch: string; path: string }) => `${f.branch}:${f.path}`;
export const fileName = (path: string) => path.split("/").pop()!;
export const nodeId = (fk: string, job: string) => `${fk}#${job}`;
export const splitNode = (id: string) => {
  const i = id.lastIndexOf("#");
  return { fk: id.slice(0, i), job: id.slice(i + 1) };
};

export const LAYOUT_PATH = ".github/ci-graph.json";
type XY = { x: number; y: number };
export type Layout = { v: 1; groups: Record<string, XY>; nodes: Record<string, XY> };

/** Keep only `{x, y}` entries with finite numbers: the file comes from the repo and may be hand-edited. */
const xyMap = (m: unknown): Record<string, XY> =>
  m && typeof m === "object"
    ? Object.fromEntries(Object.entries(m as Record<string, Partial<XY> | null>).flatMap(([k, p]) => (Number.isFinite(p?.x) && Number.isFinite(p?.y) ? [[k, { x: p!.x!, y: p!.y! }]] : [])))
    : {};

export const parseLayout = (t: string | null): Layout | null => {
  try {
    const j = t ? JSON.parse(t) : null;
    return j && j.v === 1 ? { v: 1, groups: xyMap(j.groups), nodes: xyMap(j.nodes) } : null;
  } catch {
    return null;
  }
};

/** Positions of the graph's groups and jobs, rounded to whole pixels to keep diffs quiet; removed files/jobs never appear. */
export function layoutOf(nodes: Node[]): Layout {
  const l: Layout = { v: 1, groups: {}, nodes: {} };
  for (const n of nodes) (n.type === "group" ? l.groups : l.nodes)[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
  return l;
}

const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);
/** Byte-stable `ci-graph.json` text: keys sorted at every level, 2-space indent, trailing newline. */
export const serializeLayout = (l: Layout) =>
  JSON.stringify(l, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(byKey)) : v), 2) + "\n";

/** `live`: View mode run state (live.ts). */
export type JobNodeData = { job: JobInfo; fk: string; readonly: boolean; highlight?: boolean; issue?: string; live?: Live };
/** `info`: inputs/outputs line of an external target's frame. */
export type GroupNodeData = { label: string; branch: string; readonly: boolean; entry?: boolean; error?: string; jobs: number; live?: Live; info?: string };
/** Step of a composite action, or the single node of a JavaScript/Docker action (`step` null). */
export type StepNodeData = { title: string; sub: string; if: boolean; step: Record<string, unknown> | null; live?: Live };

/** Job node size. */
export const NW = 220, NH = 72;
const PAD = 24, HEAD = 36, GAP = 80;

type FileLayout = { jobs: JobInfo[]; error?: string; on?: unknown; auto: Map<string, { x: number; y: number }> };
const layoutCache = new Map<string, FileLayout>();
const CACHE_MAX = 256;

/** Parse + dagre auto layout of one file, cached by text: drags and highlights rebuild the graph without re-parsing. */
export function fileLayout(text: string): FileLayout {
  const hit = layoutCache.get(text);
  if (hit) return hit;
  const p = parseWorkflow(text);
  const jobs = p.ok ? p.jobs : [];
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 24, ranksep: 60, marginx: PAD, marginy: PAD });
  g.setDefaultEdgeLabel(() => ({}));
  for (const j of jobs) g.setNode(j.id, { width: NW, height: NH });
  for (const j of jobs) for (const n of j.needs) if (jobs.some((x) => x.id === n)) g.setEdge(n, j.id);
  dagre.layout(g);
  const auto = new Map(jobs.map((j) => {
    const d = g.node(j.id);
    return [j.id, { x: d.x - NW / 2, y: d.y - NH / 2 + HEAD }] as const;
  }));
  const out: FileLayout = { jobs, error: p.ok ? undefined : p.error, on: p.ok ? p.on : undefined, auto };
  // FIFO bound: every keystroke in the YAML tab makes a new text
  if (layoutCache.size >= CACHE_MAX) layoutCache.delete(layoutCache.keys().next().value!);
  layoutCache.set(text, out);
  return out;
}

/** Frame size around its job positions. */
const frameSize = (ps: XY[]) => ({ width: Math.max(280, ...ps.map((p) => p.x + NW + PAD)), height: Math.max(140, ...ps.map((p) => p.y + NH + PAD)) });

/** `writable`: branches whose files can be edited (ci plus the existing default/release); others are drawn read-only. */
export function buildGraph(files: (CiFile & { text: string })[], layout: Layout | null, owner: string, repo: string, highlight: Set<string>, canWrite: boolean, writable: Set<string> = new Set([CI])) {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const order = [...files].sort((a, b) => Number(a.branch === CI) - Number(b.branch === CI) || a.branch.localeCompare(b.branch) || a.path.localeCompare(b.path));
  // left to right: entry files in the left column, ci files in the next one, files stacked within a column
  let col: "entry" | "ci" | null = null;
  let cx = 0, cy = 0, colMaxW = 0;

  const ciByPath = new Map(files.filter((f) => f.branch === CI).map((f) => [f.path, fileKey(f)]));
  const usesEdges: { from: string; toFk: string; ref: string }[] = [];

  for (const f of order) {
    const fk = fileKey(f);
    const entry = f.branch !== CI;
    const readonly = !writable.has(f.branch) || !canWrite; // jobs and arrows are editable only in writable branches with push permission
    const p = fileLayout(f.text);
    const c = entry ? "entry" : "ci";
    if (col !== c) {
      if (col) cx += colMaxW + GAP * 1.5;
      col = c;
      cy = 0;
      colMaxW = 0;
    }
    const { jobs, auto } = p;
    const pos = new Map<string, { x: number; y: number }>();
    for (const j of jobs) pos.set(j.id, layout?.nodes[nodeId(fk, j.id)] ?? auto.get(j.id)!);
    const { width: w, height: h } = frameSize([...pos.values()]);
    const gp = layout?.groups[fk] ?? { x: cx, y: cy };
    nodes.push({
      id: fk, type: "group", position: gp, selectable: false,
      data: { label: f.path, branch: f.branch, readonly: !writable.has(f.branch), entry, error: p.error, jobs: jobs.length } satisfies GroupNodeData,
      style: { width: w, height: h },
    });
    cy += h + GAP;
    colMaxW = Math.max(colMaxW, w);
    for (const j of jobs) {
      const id = nodeId(fk, j.id);
      nodes.push({ id, type: "job", parentId: fk, extent: "parent", position: pos.get(j.id)!, data: { job: j, fk, readonly, highlight: highlight.has(id) } satisfies JobNodeData, connectable: !readonly, deletable: !readonly });
      for (const n of j.needs)
        if (jobs.some((x) => x.id === n)) edges.push({ id: `needs:${nodeId(fk, n)}->${id}`, source: nodeId(fk, n), target: id, type: readonly ? undefined : "needs", deletable: !readonly, markerEnd: "arrow" as never, data: { kind: "needs" } });
      const u = parseUses(j.uses);
      if (u && u.owner.toLowerCase() === owner.toLowerCase() && u.repo.toLowerCase() === repo.toLowerCase() && ciByPath.has(u.path) && u.ref === CI) usesEdges.push({ from: id, toFk: ciByPath.get(u.path)!, ref: u.ref });
    }
  }
  for (const u of usesEdges) edges.push({ id: `uses:${u.from}->${u.toFk}`, source: u.from, target: u.toFk, targetHandle: "in", deletable: false, selectable: false, data: { kind: "uses" }, style: { strokeDasharray: "6 4" }, label: `@${u.ref}` });
  return { nodes, edges };
}

/**
 * Where an opened external target ran in this repo's runs (spec §6.3 item 11): the calling entry workflow's file name,
 * the GitHub name of the calling job (`<caller job> / <called job> / …`) and, for an action, the calling step's name.
 */
export type Scope = { workflow: string; job: string; step?: string };
/** One level of the graph window's breadcrumbs; no `scope` when opened by ref (no live state). */
export type Level = { uses: string; scope?: Scope };

/** Name GitHub gives a graph job and a step in runs. */
export const jobName = (j: Pick<JobInfo, "id" | "name">) => j.name || j.id;
export const stepName = (s: Record<string, unknown>) => (typeof s.name === "string" ? s.name : `Run ${String(s.uses ?? String(s.run ?? "").split("\n")[0])}`);

/** Paths of the tree's own `ci` workflow files. */
export const ciPathsOf = (files: CiFile[]) => new Set(files.filter((f) => f.branch === CI).map((f) => f.path));

/** `owner/repo[/path]@ref` that opens as an external graph: not local, not docker, with a ref, not one of the canvas's own `ci` files. */
export function externalUses(uses: unknown, owner: string, repo: string, ciPaths: Set<string>) {
  const a = typeof uses === "string" ? splitAction(uses) : null;
  if (!a?.ref) return null;
  return a.owner.toLowerCase() === owner.toLowerCase() && a.repo.toLowerCase() === repo.toLowerCase() && a.ref === CI && ciPaths.has(a.path) ? null : a;
}

/** Scope of a repo job (or its `step`): entry jobs by name, `ci` jobs under the job of the first entry file calling them. */
export function repoJobScope(texts: Record<string, string>, owner: string, repo: string, fk: string, job: JobInfo, step?: Record<string, unknown>): Scope | undefined {
  const i = fk.indexOf(":");
  const branch = fk.slice(0, i), path = fk.slice(i + 1);
  const at = step && { step: stepName(step) };
  if (branch !== CI) return { workflow: fileName(path), job: jobName(job), ...at };
  // shortcut: a ci file called from several entry files takes the first caller's runs; pick by run time if users need it
  for (const [k, t] of Object.entries(texts)) {
    if (k.startsWith(`${CI}:`)) continue;
    const caller = fileLayout(t).jobs.find((j) => {
      const u = parseUses(j.uses);
      return u && u.ref === CI && u.path === path && u.owner.toLowerCase() === owner.toLowerCase() && u.repo.toLowerCase() === repo.toLowerCase();
    });
    if (caller) return { workflow: fileName(k.slice(k.indexOf(":") + 1)), job: `${jobName(caller)} / ${jobName(job)}`, ...at };
  }
  return undefined;
}

/** Scope of a level opened from `job` (or one of its steps) inside a level with scope `s`; actions keep their calling step. */
export const nestedScope = (s: Scope | undefined, job: JobInfo | null, step?: Record<string, unknown>): Scope | undefined =>
  !s ? undefined : s.step || !job ? s : { workflow: s.workflow, job: `${s.job} / ${jobName(job)}`, ...(step && { step: stepName(step) }) };

type Input = { key: string; required: boolean; default?: string };
export type ActionMeta = { name?: string; description?: string; using?: string; main?: string; image?: string; steps: Record<string, unknown>[]; inputs: Input[]; outputs: string[]; error?: string };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const inputList = (ins: unknown): Input[] =>
  Object.entries(obj(ins)).map(([key, v]) => {
    const d = obj(v).default;
    return { key, required: obj(v).required === true || obj(v).required === "true", ...(d !== undefined && d !== null && { default: String(d) }) };
  });

const actionCache = new Map<string, ActionMeta>();
/** `action.yml` fields the graph shows; bad YAML gives `error`. Cached by text. */
export function parseAction(text: string): ActionMeta {
  const hit = actionCache.get(text);
  if (hit) return hit;
  let out: ActionMeta;
  try {
    const y = obj(parse(text));
    const runs = obj(y.runs);
    out = {
      name: str(y.name), description: str(y.description), using: str(runs.using), main: str(runs.main), image: str(runs.image),
      steps: Array.isArray(runs.steps) ? runs.steps.map(obj) : [], inputs: inputList(y.inputs), outputs: Object.keys(obj(y.outputs)),
      ...(!runs.using && { error: "no runs.using" }),
    };
  } catch (e) {
    out = { steps: [], inputs: [], outputs: [], error: e instanceof Error ? e.message.split("\n")[0] : "bad YAML" };
  }
  if (actionCache.size >= CACHE_MAX) actionCache.delete(actionCache.keys().next().value!);
  actionCache.set(text, out);
  return out;
}

/** Inputs and outputs of a reusable workflow (`on.workflow_call`). */
export function callIO(on: unknown) {
  const call = obj(typeof on === "string" || Array.isArray(on) ? {} : obj(on).workflow_call);
  return { inputs: inputList(call.inputs), outputs: Object.keys(obj(call.outputs)) };
}

const ioLine = ({ inputs, outputs }: { inputs: Input[]; outputs: string[] }) =>
  [
    inputs.length && `inputs: ${inputs.map((i) => `${i.key}${i.required ? "*" : ""}${i.default !== undefined ? `=${i.default}` : ""}`).join(", ")}`,
    outputs.length && `outputs: ${outputs.join(", ")}`,
  ].filter(Boolean).join(" · ") || undefined;

export const EXT = "ext";
const INFO = 24;

/**
 * Read-only graph of an external target: one frame (`EXT`); a reusable workflow's jobs with `needs` arrows (auto layout),
 * a composite action's steps in order, or one node for a JavaScript/Docker action.
 */
export function buildExternal(src: UsesSource, uses: string): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const at = uses.lastIndexOf("@");
  const frame = (ps: XY[], label: string, d: Pick<GroupNodeData, "error" | "jobs" | "info">) =>
    nodes.unshift({ id: EXT, type: "group", position: { x: 0, y: 0 }, selectable: false, draggable: false, data: { label, branch: uses.slice(at + 1), readonly: true, ...d } satisfies GroupNodeData, style: frameSize(ps) });
  const arrow = (a: string, b: string) => edges.push({ id: `needs:${a}->${b}`, source: a, target: b, deletable: false, selectable: false, markerEnd: "arrow" as never, data: { kind: "needs" } });
  const child = { parentId: EXT, extent: "parent" as const, draggable: false, connectable: false, deletable: false };
  if (src.kind === "workflow") {
    const p = fileLayout(src.text);
    const info = ioLine(callIO(p.on));
    const ps = p.jobs.map((j) => ({ ...p.auto.get(j.id)!, y: p.auto.get(j.id)!.y + (info ? INFO : 0) }));
    p.jobs.forEach((j, i) => {
      const id = nodeId(EXT, j.id);
      nodes.push({ id, type: "job", position: ps[i]!, ...child, data: { job: j, fk: EXT, readonly: true } satisfies JobNodeData });
      for (const n of j.needs) if (p.jobs.some((x) => x.id === n)) arrow(nodeId(EXT, n), id);
    });
    frame(ps, uses.slice(0, at), { error: p.error, jobs: p.jobs.length, info });
    return { nodes, edges };
  }
  const a = parseAction(src.text);
  const info = ioLine(a);
  const y = HEAD + PAD + (info ? INFO : 0);
  const items: StepNodeData[] =
    a.using === "composite"
      ? a.steps.map((s) => ({ title: str(s.name) ?? str(s.id) ?? (s.uses ? "uses" : "run"), sub: str(s.uses) ?? String(s.run ?? "").trim().split("\n")[0]!, if: s.if !== undefined, step: s }))
      : a.using ? [{ title: a.using, sub: a.main ?? a.image ?? "", if: false, step: null }] : [];
  const ps = items.map((_, i) => ({ x: PAD + i * (NW + 60), y }));
  items.forEach((d, i) => {
    nodes.push({ id: nodeId(EXT, String(i)), type: "step", position: ps[i]!, ...child, data: d });
    if (i) arrow(nodeId(EXT, String(i - 1)), nodeId(EXT, String(i)));
  });
  frame(ps, a.name ?? uses.slice(0, at), { error: a.error, jobs: items.length, info });
  return { nodes, edges };
}
