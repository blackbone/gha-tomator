import { parseDocument } from "yaml";
import { parseWorkflow, type JobInfo } from "./workflow";

/** First cycle found in a needs graph, as a list of job ids (closed: first === last), or null. */
export function findCycle(jobs: Pick<JobInfo, "id" | "needs">[]): string[] | null {
  const deps = new Map(jobs.map((j) => [j.id, j.needs]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1);
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      if (!deps.has(d)) continue;
      const c = visit(d);
      if (c) return c;
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const j of jobs) {
    const c = visit(j.id);
    if (c) return c;
  }
  return null;
}

/**
 * Would adding `target needs source` create a cycle? Returns the closed cycle it would make (needs direction,
 * starting at target) or null. Only paths through the new edge count: a cycle already in the file does not block it.
 */
export function cycleIfConnect(jobs: Pick<JobInfo, "id" | "needs">[], source: string, target: string): string[] | null {
  if (source === target) return [source, source];
  const deps = new Map(jobs.map((j) => [j.id, j.needs]));
  const seen = new Set<string>();
  // does `id` already depend on target through needs?
  const path = (id: string): string[] | null => {
    if (id === target) return [id];
    if (seen.has(id)) return null;
    seen.add(id);
    for (const d of deps.get(id) ?? []) {
      const p = path(d);
      if (p) return [id, ...p];
    }
    return null;
  };
  const p = path(source);
  return p && [target, ...p];
}

/**
 * Banner text for a connect rejected by `cycleIfConnect`: the cycle in arrow direction (dependency → dependent),
 * starting at the edge's target, e.g. "Edge package → prepare rejected: cycle prepare → compile → package → prepare".
 */
export function cycleMessage(source: string, target: string, cycle: string[]) {
  return `Edge ${source} → ${target} rejected: cycle ${[...cycle].reverse().join(" → ")}`;
}

/** Which publish check an issue fails: YAML parse, workflow schema, `needs` references, `needs` cycles. */
export type IssueKind = "parse" | "schema" | "ref" | "cycle";
export type Issue = { path: string; kind: IssueKind; job?: string; message: string; line?: number };

/** Unknown `needs` references and cycles: what the Actions schema cannot see. */
function graphIssues(path: string, jobs: JobInfo[]): Issue[] {
  const issues: Issue[] = [];
  const ids = new Set(jobs.map((j) => j.id));
  for (const j of jobs) for (const n of j.needs) if (!ids.has(n)) issues.push({ path, kind: "ref", job: j.id, message: `job ${j.id}: needs unknown job ${n}` });
  const c = findCycle(jobs);
  if (c) issues.push({ path, kind: "cycle", job: c[0], message: `needs cycle: ${c.join(" → ")}` });
  return issues;
}

/** Cheap synchronous checks: YAML parse, `on:`, runs-on/uses, `needs` references and cycles. */
export function validateWorkflow(path: string, text: string): Issue[] {
  const p = parseWorkflow(text);
  if (!p.ok) return [{ path, kind: "parse", message: p.error }];
  const issues: Issue[] = [];
  if (p.on === undefined) issues.push({ path, kind: "schema", message: "missing on:" });
  for (const j of p.jobs) if (!j.runsOn && !j.uses) issues.push({ path, kind: "schema", job: j.id, message: `job ${j.id}: needs runs-on or uses` });
  return [...issues, ...graphIssues(path, p.jobs)];
}

/** Full validation: the Actions workflow schema (with lines) plus `needs` references and cycles. */
export async function validateWorkflowFull(path: string, text: string): Promise<Issue[]> {
  const p = parseWorkflow(text);
  if (!p.ok) return [{ path, kind: "parse", message: p.error }];
  // The schema parser expands aliases itself (an alias bomb takes seconds): let yaml's alias-count guard refuse it first.
  try {
    parseDocument(text).toJS();
  } catch (e) {
    return [{ path, kind: "parse", message: (e as Error).message }];
  }
  // Loaded on demand: the parser and its schema JSON stay out of the main bundle.
  const { parseWorkflow: parseSchema, NoOperationTraceWriter } = await import("@actions/workflow-parser");
  const { context } = parseSchema({ name: path, content: text }, new NoOperationTraceWriter());
  // The schema already reports a missing `on:` and runs-on/uses, so the cheap duplicates are left out.
  // shortcut: schema issues carry a line but no job id (JobInfo has no ranges), add job ranges when the graph must highlight them.
  const schema = context.errors.getErrors().map((e): Issue => ({ path, kind: "schema", message: e.rawMessage, line: e.range?.start.line }));
  return [...schema, ...graphIssues(path, p.jobs)];
}
