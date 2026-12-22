import dagre from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import type { CiFile } from "@shared/schemas";
import { parseUses, parseWorkflow, type JobInfo } from "@shared/yaml/workflow";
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
export type GroupNodeData = { label: string; branch: string; readonly: boolean; entry?: boolean; error?: string; jobs: number; live?: Live };

/** Job node size. */
export const NW = 220, NH = 72;
const PAD = 24, HEAD = 36, GAP = 80;

type FileLayout = { jobs: JobInfo[]; error?: string; auto: Map<string, { x: number; y: number }> };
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
  const out: FileLayout = { jobs, error: p.ok ? undefined : p.error, auto };
  // FIFO bound: every keystroke in the YAML tab makes a new text
  if (layoutCache.size >= CACHE_MAX) layoutCache.delete(layoutCache.keys().next().value!);
  layoutCache.set(text, out);
  return out;
}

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
    const w = Math.max(280, ...[...pos.values()].map((p) => p.x + NW + PAD));
    const h = Math.max(140, ...[...pos.values()].map((p) => p.y + NH + PAD));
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
