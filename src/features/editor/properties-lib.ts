import { plural } from "@/lib/utils";
import type { BlockKey, EditField, JobInfo } from "@shared/yaml/workflow";

export const FIELDS: { field: EditField; value: (j: JobInfo) => string | undefined }[] = [
  { field: "name", value: (j) => j.name },
  { field: "runs-on", value: (j) => j.runsOn },
  { field: "if", value: (j) => j.if },
  { field: "timeout-minutes", value: (j) => j.timeout },
];
/** Fields shown for a job: a reusable-workflow call has `uses` instead of runs-on/timeout/environment. */
export const fieldsOf = (j: JobInfo): typeof FIELDS =>
  j.uses
    ? [FIELDS[0]!, { field: "uses", value: (x) => x.uses }, FIELDS[2]!]
    : [...FIELDS, { field: "environment", value: (x) => x.environment }];

/** `branch:path` file key → its parts (git refs cannot contain `:`). */
export const splitFileKey = (fk: string) => {
  const i = fk.indexOf(":");
  return { branch: fk.slice(0, i), path: fk.slice(i + 1) };
};

/** Why a field (or `needs`) of the job can't be edited from the panel, or undefined when it can. */
export function blockReason(job: JobInfo, field: EditField | BlockKey | "needs", { readonly, canWrite }: { readonly: boolean; canWrite: boolean }) {
  if (readonly) return "read-only file: not on a writable branch";
  if (!canWrite) return "write access required";
  // a reusable-workflow call accepts neither key next to `uses`
  if (job.uses && (field === "runs-on" || field === "timeout-minutes")) return "not allowed with uses";
  const locked = job.locked[field] ?? job.locked.job;
  return locked && `${locked}: edit in the YAML tab`;
}

/** Read-only facts of the job shown under the editable fields. */
export function readonlyFacts(job: JobInfo): string[] {
  return [
    job.matrix && (job.matrix.kind === "static" ? `matrix: ${plural(job.matrix.size, "combination")}` : "matrix: dynamic"),
    job.concurrency && "concurrency: set",
  ].filter((x): x is string => !!x);
}

/** Commit an input draft through `set` (false = rejected) and return what the input should show. */
export function commitDraft(draft: string, value: string, set: (v: string) => boolean): string {
  const v = draft.trim();
  if (v === value) return value;
  return set(v) ? v : value;
}
