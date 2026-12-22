import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Edge, Node } from "@xyflow/react";
import { api, repoPath } from "@/api/client";
import type { Job, Run, RunDetail } from "@/api/types";
import { statusOf, type Tone } from "@/components/status";
import { POLL } from "@/features/actions/tools";
import { every } from "@/lib/poll";
import { cn } from "@/lib/utils";
import { EXT, fileName, splitNode, type GroupNodeData, type JobNodeData, type Scope } from "./model";

/** View state of a frame or job: its run status tone; `pulse` only while running; `run` for frames. */
export type Live = { tone: Tone; pulse: boolean; run?: Run };
/** Last run of an entry workflow with its jobs. */
export type LastRun = { run: Run; jobs: Job[] };
type State = Pick<Job, "status" | "conclusion">;

const OUTLINE: Record<Tone, string> = { ok: "outline-ok", bad: "outline-bad", warn: "outline-warn", muted: "outline-fg-subtle" };
/** Outline classes of a live node; none without a run. */
export const liveCls = (l?: Live) => l && cn("outline-2 outline-offset-2", OUTLINE[l.tone], l.pulse && "dag-pulse");

const liveOf = (s: State, run?: Run): Live => ({ tone: statusOf(s.status, s.conclusion).tone, pulse: s.status === "in_progress", run });

/** One state for the GitHub jobs of one graph job (matrix legs, called jobs): running, then waiting, then failed, then success. */
export function mergeStates(js: State[]): State | undefined {
  return js.find((j) => j.status === "in_progress") ?? js.find((j) => j.status !== "completed") ?? js.find((j) => statusOf(j.status, j.conclusion).tone === "bad") ?? js.find((j) => j.conclusion === "success") ?? js[0];
}

/** GitHub jobs of a graph job named `name`: itself, its matrix legs `name (…)` and, for a call, `name / …`. */
const jobsNamed = (jobs: Job[], name: string) => jobs.filter((j) => j.name === name || j.name.startsWith(`${name} (`) || j.name.startsWith(`${name} / `));
const nameOf = (n: Node) => (n.data as JobNodeData).job.name || (n.data as JobNodeData).job.id;
const group = (n?: Node) => n?.data as GroupNodeData | undefined;

/** Workflow file names whose runs a frame shows: an entry file's own, or the entry files calling a `ci` file. */
export function workflowsOf(nodes: Node[], edges: Edge[], fk: string): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const g = group(byId.get(fk));
  if (!g) return [];
  if (g.entry) return [fileName(g.label)];
  return [...new Set(edges.filter((e) => e.target === fk && (e.data as { kind: string }).kind === "uses").map((e) => fileName(group(byId.get(splitNode(e.source).fk))!.label)))];
}

/**
 * Live state per node id from the last runs by entry file name. Entry frames and jobs take their run; a `ci` file takes
 * the latest run that called it, its jobs the GitHub jobs named `<caller job> / <called job>` there.
 */
export function liveState(nodes: Node[], edges: Edge[], last: Map<string, LastRun>): Map<string, Live> {
  const out = new Map<string, Live>();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lastOf = (fk: string) => {
    const g = group(byId.get(fk));
    return g?.entry ? last.get(fileName(g.label)) : undefined;
  };
  for (const n of nodes) {
    const r = lastOf(n.parentId ?? n.id);
    if (!r) continue;
    const s = n.parentId ? mergeStates(jobsNamed(r.jobs, nameOf(n))) : r.run;
    if (s) out.set(n.id, liveOf(s, n.parentId ? undefined : r.run));
  }
  // ci files: the latest call wins
  const calls = new Map<string, { r: LastRun; caller: string; s: State }>();
  for (const e of edges) {
    if ((e.data as { kind: string }).kind !== "uses") continue;
    const r = lastOf(splitNode(e.source).fk);
    const caller = byId.get(e.source);
    if (!r || !caller) continue;
    const s = mergeStates(jobsNamed(r.jobs, nameOf(caller)));
    const prev = calls.get(e.target);
    if (s && (!prev || r.run.id > prev.r.run.id)) calls.set(e.target, { r, caller: nameOf(caller), s });
  }
  for (const [fk, c] of calls) out.set(fk, liveOf(c.s, c.r.run));
  for (const n of nodes) {
    const c = n.parentId && calls.get(n.parentId);
    const s = c && mergeStates(c.r.jobs.filter((j) => j.name === `${c.caller} / ${nameOf(n)}` || j.name.startsWith(`${c.caller} / ${nameOf(n)} (`)));
    if (s) out.set(n.id, liveOf(s));
  }
  return out;
}

/**
 * Live state of an external level (spec §6.3 item 11) from the last run of its calling entry workflow, as GitHub shows it:
 * a reusable workflow's frame takes the calling job, its jobs `<scope job> / <job>`; an action (`scope.step`) has no inner
 * statuses, so its frame and nodes take the calling step.
 */
export function externalLive(nodes: Node[], scope: Scope, last: LastRun): Map<string, Live> {
  const out = new Map<string, Live>();
  const callers = jobsNamed(last.jobs, scope.job);
  const step = scope.step && mergeStates(callers.flatMap((j) => j.steps.filter((s) => s.name === scope.step)));
  for (const n of nodes) {
    const run = n.id === EXT ? last.run : undefined;
    const s = scope.step ? step : n.id === EXT ? mergeStates(callers) : n.type === "job" ? mergeStates(jobsNamed(last.jobs, `${scope.job} / ${nameOf(n)}`)) : undefined;
    if (s) out.set(n.id, liveOf(s, run));
  }
  return out;
}

/** Entry workflow file names of the graph: one last-run query each. */
export const entryNames = (nodes: Node[]) => [...new Set(nodes.flatMap((n) => (n.type === "group" && group(n)!.entry ? [fileName(group(n)!.label)] : [])))];

const runsOf = (results: { data?: LastRun | null }[]) => results.map((r) => r.data);

/** Last run (with jobs) of each named entry workflow on `branch` ("" = all); polled only while that run is active. */
export function useLastRuns(owner: string, repo: string, names: string[], branch: string): Map<string, LastRun> {
  const base = repoPath(owner, repo);
  const data = useQueries({
    queries: names.map((name) => ({
      queryKey: ["dag-last-run", owner, repo, name, branch],
      queryFn: async (): Promise<LastRun | null> => {
        const { runs } = await api<{ runs: Run[] }>(`${base}/runs?${new URLSearchParams({ workflow: name, per_page: "1", ...(branch && { branch }) })}`);
        if (!runs[0]) return null;
        const d = await api<RunDetail>(`${base}/runs/${runs[0].id}`);
        return { run: d.run, jobs: d.jobs };
      },
      refetchInterval: (q: { state: { data?: LastRun | null } }) => (q.state.data && q.state.data.run.status !== "completed" ? every(POLL * 1000)() : false),
    })),
    combine: runsOf,
  });
  return useMemo(() => new Map(names.flatMap((n, i) => (data[i] ? [[n, data[i]] as const] : []))), [names, data]);
}
