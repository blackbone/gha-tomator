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

/** Would adding `target needs source` create a cycle? Returns the cycle or null. */
export function cycleIfConnect(jobs: Pick<JobInfo, "id" | "needs">[], source: string, target: string) {
  if (source === target) return [source, source];
  return findCycle(jobs.map((j) => (j.id === target ? { ...j, needs: [...j.needs, source] } : j)));
}

export type Issue = { path: string; job?: string; message: string };

export function validateWorkflow(path: string, text: string): Issue[] {
  const p = parseWorkflow(text);
  if (!p.ok) return [{ path, message: p.error }];
  const issues: Issue[] = [];
  const ids = new Set(p.jobs.map((j) => j.id));
  if (p.on === undefined) issues.push({ path, message: "missing on:" });
  for (const j of p.jobs) {
    if (!j.runsOn && !j.uses) issues.push({ path, job: j.id, message: `job ${j.id}: needs runs-on or uses` });
    for (const n of j.needs) if (!ids.has(n)) issues.push({ path, job: j.id, message: `job ${j.id}: needs unknown job ${n}` });
  }
  const c = findCycle(p.jobs);
  if (c) issues.push({ path, job: c[0], message: `needs cycle: ${c.join(" → ")}` });
  return issues;
}
