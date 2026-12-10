/**
 * Workflow YAML: read jobs with source ranges and patch the text in place.
 * Nothing is ever re-serialized: every edit replaces/inserts/removes a byte range of the original string.
 */
import { isAlias, isMap, isScalar, isSeq, parseDocument, stringify, type Document, type Node, type Pair, type YAMLMap } from "yaml";

export type MatrixInfo = { kind: "static"; size: number } | { kind: "dynamic" } | null;
export type JobInfo = {
  id: string;
  name?: string;
  runsOn?: string;
  uses?: string;
  needs: string[];
  if?: string;
  timeout?: string;
  matrix: MatrixInfo;
  concurrency: boolean;
  /** Number of `steps` items and `env` keys: 0 when absent or empty, undefined when set but not countable (alias, expression). */
  steps?: number;
  env?: number;
  /** Fields whose graph editing is blocked (alias/anchor/merge/flow style), with the reason. */
  locked: Partial<Record<EditField | "needs" | "job", string>>;
};
export type EditField = "name" | "if" | "runs-on" | "timeout-minutes";
export type ParsedWorkflow = { ok: true; name?: string; jobs: JobInfo[]; on: unknown; runName?: string } | { ok: false; error: string };

const parse = (text: string) => parseDocument(text, { keepSourceTokens: true, uniqueKeys: false });
const keyOf = (p: Pair) => (isScalar(p.key) ? String(p.key.value) : undefined);
const get = (m: YAMLMap, k: string) => m.items.find((p) => keyOf(p) === k) as Pair<Node, Node> | undefined;
const scalarStr = (n: unknown) => (isScalar(n) && n.value !== null && typeof n.value !== "object" ? String(n.value) : undefined);
const eolOf = (t: string) => (t.includes("\r\n") ? "\r\n" : "\n");
const lineStart = (t: string, i: number) => t.lastIndexOf("\n", i - 1) + 1;
const lineEndIncl = (t: string, i: number) => {
  const n = t.indexOf("\n", i);
  return n === -1 ? t.length : n + 1;
};
const col = (t: string, i: number) => i - lineStart(t, i);
const splice = (t: string, from: number, to: number, ins: string) => t.slice(0, from) + ins + t.slice(to);

function docErrors(doc: Document) {
  return doc.errors.length ? doc.errors.map((e) => e.message.split("\n")[0]).join("; ") : null;
}

function jobsMap(doc: Document): YAMLMap | string {
  if (!isMap(doc.contents)) return "top level is not a mapping";
  const j = get(doc.contents, "jobs");
  if (!j) return "no jobs:";
  if (isAlias(j.value)) return "jobs: is an alias";
  if (!isMap(j.value)) return "jobs: is not a mapping";
  return j.value;
}

function needsList(n: Node | null | undefined): string[] {
  if (!n) return [];
  if (isScalar(n)) return n.value == null || n.value === "" ? [] : [String(n.value)];
  if (isSeq(n)) return n.items.map((x) => scalarStr(x)).filter((x): x is string => !!x);
  return [];
}

function matrixOf(job: YAMLMap): MatrixInfo {
  const s = get(job, "strategy")?.value;
  if (!s) return null;
  const m = isMap(s) ? get(s, "matrix")?.value : undefined;
  if (!m) return null;
  if (!isMap(m)) return { kind: "dynamic" };
  let size = 1, any = false;
  for (const p of m.items) {
    const k = keyOf(p as Pair);
    if (k === "include" || k === "exclude") continue;
    if (!isSeq(p.value)) return { kind: "dynamic" };
    size *= p.value.items.length;
    any = true;
  }
  const inc = get(m, "include")?.value;
  const exc = get(m, "exclude")?.value;
  if ((inc && !isSeq(inc)) || (exc && !isSeq(exc))) return { kind: "dynamic" };
  const incN = isSeq(inc) ? inc.items.length : 0;
  const excN = isSeq(exc) ? exc.items.length : 0;
  return { kind: "static", size: (any ? size : 0) - excN + incN };
}

const countOf = (n: unknown) => (isSeq(n) || isMap(n) ? n.items.length : n == null || (isScalar(n) && n.value == null) ? 0 : undefined);

function lockReason(n: Node | null | undefined, allowSeq = false): string | undefined {
  if (!n) return undefined;
  if (isAlias(n)) return "defined via alias";
  if ((n as { anchor?: string }).anchor) return "has an anchor";
  if (isScalar(n)) return n.type === "BLOCK_LITERAL" || n.type === "BLOCK_FOLDED" ? "block scalar" : undefined;
  if (allowSeq && isSeq(n)) return n.items.every((x) => isScalar(x) && !isAlias(x)) ? undefined : "complex sequence";
  return "not a scalar";
}

export function parseWorkflow(text: string): ParsedWorkflow {
  const doc = parse(text);
  const err = docErrors(doc);
  if (err) return { ok: false, error: err };
  const jm = jobsMap(doc);
  if (typeof jm === "string") return { ok: false, error: jm };
  const top = doc.contents as YAMLMap;
  const jobs: JobInfo[] = [];
  for (const p of jm.items as Pair<Node, Node>[]) {
    const id = keyOf(p);
    if (!id) continue;
    const v = p.value;
    const locked: JobInfo["locked"] = {};
    if (!isMap(v) || isAlias(v)) {
      jobs.push({ id, needs: [], matrix: null, concurrency: false, steps: 0, env: 0, locked: { job: "job is not a block mapping" } });
      continue;
    }
    if (v.flow) locked.job = "flow-style job";
    if (v.items.some((x) => keyOf(x as Pair) === "<<")) locked.job = "merge key";
    const field = (k: string, seq = false) => {
      const pair = get(v, k);
      const r = locked.job ?? lockReason(pair?.value, seq);
      if (r) locked[k as EditField] = r;
      return pair?.value;
    };
    const needsNode = field("needs", true);
    jobs.push({
      id,
      name: scalarStr(field("name")),
      runsOn: scalarStr(field("runs-on")) ?? (get(v, "runs-on") ? "(expression)" : undefined),
      uses: scalarStr(get(v, "uses")?.value),
      needs: needsList(needsNode),
      if: scalarStr(field("if")),
      timeout: scalarStr(field("timeout-minutes")),
      matrix: matrixOf(v),
      concurrency: !!get(v, "concurrency"),
      steps: countOf(get(v, "steps")?.value),
      env: countOf(get(v, "env")?.value),
      locked,
    });
  }
  return { ok: true, name: scalarStr(get(top, "name")?.value), jobs, on: (top.toJSON() as any)?.on, runName: scalarStr(get(top, "run-name")?.value) };
}

/** 1-based line of each job key (source order), for the YAML tab; empty when `jobs:` cannot be read. */
export function jobLines(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const jm = jobsMap(parse(text));
  if (typeof jm === "string") return out;
  let line = 1, at = 0;
  for (const p of jm.items as Pair<Node>[]) {
    const id = keyOf(p), off = p.key?.range?.[0];
    if (!id || off === undefined) continue;
    for (; at < off; at++) if (text.charCodeAt(at) === 10) line++;
    out.set(id, line);
  }
  return out;
}

class PatchError extends Error {}
export { PatchError };

function jobCtx(text: string, id: string) {
  const doc = parse(text);
  const err = docErrors(doc);
  if (err) throw new PatchError(`YAML error: ${err}`);
  const jm = jobsMap(doc);
  if (typeof jm === "string") throw new PatchError(jm);
  const pair = jm.items.find((p) => keyOf(p as Pair) === id) as Pair<Node, YAMLMap> | undefined;
  if (!pair) throw new PatchError(`job ${id} not found`);
  if (!isMap(pair.value) || pair.value.flow) throw new PatchError(`job ${id} is not a block mapping: edit in the YAML tab`);
  return { doc, jm, pair, job: pair.value };
}

const fmtScalar = (v: string) => stringify(v).replace(/\n$/, "");
const fmtIds = (ids: string[]) => (ids.length === 1 ? fmtScalar(ids[0]!) : `[${ids.map(fmtScalar).join(", ")}]`);

/** Insert `key: value` as the first key of the job (indent of its sibling keys). */
function insertKey(text: string, job: YAMLMap, key: string, value: string) {
  const first = job.items[0] as Pair<Node> | undefined;
  if (!first?.key?.range) throw new PatchError("empty job: edit in the YAML tab");
  const at = lineStart(text, first.key.range[0]);
  const ind = text.slice(at, first.key.range[0]);
  if (ind.trim()) throw new PatchError("unexpected job layout: edit in the YAML tab");
  return splice(text, at, at, `${ind}${key}: ${value}${eolOf(text)}`);
}

/** Remove a whole `key: value` pair (its lines). */
function removePair(text: string, p: Pair<Node, Node>) {
  const from = lineStart(text, p.key!.range![0]);
  const end = p.value?.range ? p.value.range[1] : p.key!.range![1];
  return splice(text, from, lineEndIncl(text, Math.max(end - 1, from)), "");
}

export function setNeeds(text: string, id: string, next: string[]): string {
  const { job } = jobCtx(text, id);
  const pair = get(job, "needs");
  const cur = needsList(pair?.value);
  if (cur.length === next.length && cur.every((x, i) => x === next[i])) return text;
  if (!pair) return next.length ? insertKey(text, job, "needs", fmtIds(next)) : text;
  const reason = lockReason(pair.value, true);
  if (reason) throw new PatchError(`needs of ${id} is ${reason}: edit in the YAML tab`);
  if (!next.length) return removePair(text, pair);
  const v = pair.value!;
  let [s, e] = v.range!;
  while (e > s && /\s/.test(text[e - 1]!)) e--; // block seq range may end after the newline
  if (isSeq(v) && !v.flow) {
    const ind = " ".repeat(col(text, s));
    return splice(text, s, e, next.map((x, i) => `${i ? ind : ""}- ${fmtScalar(x)}`).join(eolOf(text)));
  }
  if (isSeq(v)) return splice(text, s, e, `[${next.map(fmtScalar).join(", ")}]`);
  return splice(text, s, e, fmtIds(next));
}

export function setField(text: string, id: string, field: EditField, value: string): string {
  const { job } = jobCtx(text, id);
  const pair = get(job, field);
  const v = value.trim();
  if (!pair) return v ? insertKey(text, job, field, field === "timeout-minutes" && /^\d+$/.test(v) ? v : fmtScalar(v)) : text;
  const reason = lockReason(pair.value);
  if (reason) throw new PatchError(`${field} of ${id} is ${reason}: edit in the YAML tab`);
  if (scalarStr(pair.value) === v) return text;
  if (!v) return removePair(text, pair);
  const [s, e] = pair.value!.range!;
  const sc = pair.value as unknown as { type?: string };
  const out = field === "timeout-minutes" && /^\d+$/.test(v) ? v : sc.type === "QUOTE_DOUBLE" ? JSON.stringify(v) : sc.type === "QUOTE_SINGLE" ? `'${v.replace(/'/g, "''")}'` : fmtScalar(v);
  return splice(text, s, e, out);
}

export const JOB_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export function addJob(text: string, id: string, runsOn = "ubuntu-latest"): string {
  if (!JOB_ID.test(id)) throw new PatchError(`invalid job id: ${id}`);
  const doc = parse(text);
  const err = docErrors(doc);
  if (err) throw new PatchError(`YAML error: ${err}`);
  const jm = jobsMap(doc);
  if (typeof jm === "string") throw new PatchError(jm);
  if (jm.flow) throw new PatchError("jobs: is flow style: edit in the YAML tab");
  if (jm.items.some((p) => keyOf(p as Pair) === id)) throw new PatchError(`job ${id} already exists`);
  const eol = eolOf(text);
  const firstPair = jm.items[0] as Pair<Node, Node> | undefined;
  let ind = "  ", step = "  ";
  if (firstPair?.key?.range) {
    ind = " ".repeat(col(text, firstPair.key.range[0]));
    const child = isMap(firstPair.value) ? (firstPair.value.items[0] as Pair<Node> | undefined) : undefined;
    if (child?.key?.range) step = " ".repeat(Math.max(1, col(text, child.key.range[0]) - ind.length));
  }
  const i2 = ind + step;
  const block = [`${ind}${id}:`, `${i2}runs-on: ${fmtScalar(runsOn)}`, `${i2}steps:`, `${i2}${step}- run: echo "TODO ${id}"`].join(eol) + eol;
  if (!firstPair) {
    // `jobs: {}` or `jobs:` with nothing: append after the jobs key line
    const jobsPair = (doc.contents as YAMLMap).items.find((p) => keyOf(p as Pair) === "jobs") as Pair<Node, Node>;
    const at = lineEndIncl(text, jobsPair.key!.range![0]);
    return splice(text, at, at, (at === text.length && !text.endsWith("\n") ? eol : "") + block);
  }
  const at = lineEndIncl(text, jm.range![1] - 1);
  const pre = at === text.length && !text.endsWith("\n") ? eol : "";
  return splice(text, at, at, pre + block);
}

/** Places outside job `id` that reference `needs.<id>.` (outputs). */
export function outputRefs(text: string, id: string): string[] {
  const re = new RegExp(`needs\\.${id.replace(/[-]/g, "\\-")}\\.`, "g");
  const lines = text.split("\n");
  return lines.flatMap((l, i) => (re.test(l) ? [`line ${i + 1}: ${l.trim()}`] : []));
}

export function deleteJob(text: string, id: string): string {
  const { pair, jm } = jobCtx(text, id);
  const refs = outputRefs(text, id);
  if (refs.length) throw new PatchError(`job ${id} outputs are referenced:\n${refs.join("\n")}`);
  let from = lineStart(text, pair.key!.range![0]);
  // include comment lines directly above the job key
  while (from > 0) {
    const prev = lineStart(text, from - 1);
    if (!/^\s*#/.test(text.slice(prev, from))) break;
    from = prev;
  }
  const end = lineEndIncl(text, pair.value!.range![1] - 1);
  let out = splice(text, from, end, "");
  for (const p of jm.items as Pair<Node, Node>[]) {
    const other = keyOf(p);
    if (other && other !== id && needsList(isMap(p.value) ? get(p.value, "needs")?.value : null).includes(id)) {
      const cur = needsList(get(jobCtx(out, other).job, "needs")?.value);
      out = setNeeds(out, other, cur.filter((x) => x !== id));
    }
  }
  return out;
}

/** `{owner}/{repo}/.github/workflows/<file>@<ref>` → { path, ref } */
export function parseUses(uses?: string) {
  const m = uses && /^([\w.-]+)\/([\w.-]+)\/(\.github\/workflows\/[\w.-]+\.ya?ml)@(.+)$/.exec(uses);
  return m ? { owner: m[1]!, repo: m[2]!, path: m[3]!, ref: m[4]! } : null;
}
