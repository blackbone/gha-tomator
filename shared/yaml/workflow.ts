/**
 * Workflow YAML: read jobs with source ranges and patch the text in place.
 * Nothing is ever re-serialized: every edit replaces/inserts/removes a byte range of the original string.
 */
import { Document as YDoc, YAMLMap as YMap, isAlias, isMap, isNode, isScalar, isSeq, parseDocument, stringify, visit, type Document, type Node, type Pair, type YAMLMap, type YAMLSeq } from "yaml";

export type MatrixInfo = { kind: "static"; size: number } | { kind: "dynamic" } | null;
export type JobInfo = {
  id: string;
  /** 1-based line of the job key. */
  line: number;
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
  environment?: string;
  /** Plain JS values of the structured keys (undefined when absent). */
  with?: Record<string, unknown>;
  envMap?: Record<string, unknown>;
  stepList?: Record<string, unknown>[];
  secretsInherit: boolean;
  /** Fields whose graph editing is blocked (alias/anchor/merge/flow style), with the reason. */
  locked: Partial<Record<EditField | BlockKey | "needs" | "job", string>>;
};
export type EditField = "name" | "if" | "runs-on" | "timeout-minutes" | "uses" | "environment";
/** Job keys whose whole value is replaced by panel edits. */
export type BlockKey = "with" | "env" | "steps" | "secrets";
export type TopField = "name" | "run-name";
export type ParsedWorkflow =
  | { ok: true; name?: string; jobs: JobInfo[]; on: unknown; runName?: string; /** why `on:` can't be edited from the panel */ onLocked?: string; topLocked: Partial<Record<TopField, string>> }
  | { ok: false; error: string };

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
  // `jobs:` with nothing under it (e.g. the last job deleted): an empty mapping, + Job inserts after the key line
  if (j.value == null || (isScalar(j.value) && (j.value.value == null || j.value.value === ""))) return new YMap();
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
  let line = 1, at = 0;
  for (const p of jm.items as Pair<Node, Node>[]) {
    const id = keyOf(p);
    if (!id) continue;
    // keys come in source order: count newlines once up to each key
    for (const off = p.key.range?.[0] ?? at; at < off; at++) if (text.charCodeAt(at) === 10) line++;
    const v = p.value;
    const locked: JobInfo["locked"] = {};
    if (!isMap(v) || isAlias(v)) {
      jobs.push({ id, line, needs: [], matrix: null, concurrency: false, steps: 0, env: 0, secretsInherit: false, locked: { job: "job is not a block mapping" } });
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
    const block = (k: BlockKey) => {
      const n = get(v, k)?.value;
      const r = locked.job ?? (n && (isAlias(n) || (n as { anchor?: string }).anchor || hasAlias(n)) ? "uses an alias or anchor" : undefined);
      if (r) locked[k] = r;
      return n ? n.toJSON() : undefined;
    };
    const withV = block("with"), envV = block("env"), stepsV = block("steps"), secretsV = block("secrets");
    jobs.push({
      id,
      line,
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
      environment: scalarStr(field("environment")),
      with: isObj(withV) ? withV : undefined,
      envMap: isObj(envV) ? envV : undefined,
      stepList: Array.isArray(stepsV) ? stepsV.map((x) => (isObj(x) ? x : {})) : undefined,
      secretsInherit: secretsV === "inherit",
      locked,
    });
    if (stepsV !== undefined && !Array.isArray(stepsV)) locked.steps ??= "steps is not a list";
    if (withV !== undefined && !isObj(withV)) locked.with ??= "with is not a mapping";
    if (envV !== undefined && !isObj(envV)) locked.env ??= "env is not a mapping";
    if (secretsV !== undefined && secretsV !== "inherit") locked.secrets ??= "secrets is a mapping";
  }
  const onPair = get(top, "on");
  const onN = onPair?.value;
  const onLocked = onN && (isAlias(onN) || (onN as { anchor?: string }).anchor || hasAlias(onN)) ? "on: uses an alias or anchor" : undefined;
  const topLocked: Partial<Record<TopField, string>> = {};
  for (const k of ["name", "run-name"] as TopField[]) {
    const r = lockReason(get(top, k)?.value);
    if (r) topLocked[k] = r;
  }
  return { ok: true, name: scalarStr(get(top, "name")?.value), jobs, on: (top.toJSON() as any)?.on, runName: scalarStr(get(top, "run-name")?.value), onLocked, topLocked };
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
function hasAlias(n: Node): boolean {
  let found = false;
  visit(n, { Alias: () => ((found = true), visit.BREAK), Node: (_, x) => ((x as { anchor?: string }).anchor ? ((found = true), visit.BREAK) : undefined) });
  return found;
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

const created = new WeakSet<object>();
const deepEq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Plain JS of a node, aliases/anchors already refused by the callers. */
const js = (n: unknown) => (n && typeof n === "object" && "toJSON" in n ? (n as Node).toJSON() : n);

/**
 * Node for `value` that reuses the old node's parts: unchanged subtrees are kept as they are (style, quotes, comments),
 * changed ones get the old comments; map entries match by key, list items by equal content first, then by index.
 */
export function mergeNode(doc: Document, old: unknown, value: unknown): Node {
  if (isAlias(old)) old = undefined;
  if (old && deepEq(js(old), value)) return old as Node;
  // yaml puts comments above the first entry on the collection: move them to that entry so they travel with it
  if ((isSeq(old) || isMap(old)) && !old.flow && old.commentBefore && old.items.length) {
    const first = isSeq(old) ? (old.items[0] as Node) : ((old.items[0] as Pair<Node>).key as Node);
    if (first && typeof first === "object") {
      first.commentBefore = [old.commentBefore, first.commentBefore].filter(Boolean).join("\n");
      old.commentBefore = undefined;
    }
  }
  let n: Node;
  if (isObj(value) && isMap(old)) {
    const m = doc.createNode({}) as YAMLMap;
    for (const [k, x] of Object.entries(value)) {
      const op = get(old, k);
      m.items.push(doc.createPair(op && isScalar(op.key) ? op.key : doc.createNode(k), mergeNode(doc, op?.value, x)) as never);
    }
    m.flow = old.flow && Object.values(value).every((x) => typeof x !== "object" || x === null);
    n = m;
  } else if (Array.isArray(value) && isSeq(old)) {
    const olds = old.items.map(js);
    const used = new Set<number>();
    const pick = value.map((x) => {
      const j = olds.findIndex((o, k) => !used.has(k) && deepEq(o, x));
      if (j >= 0) used.add(j);
      return j;
    });
    const seq = doc.createNode([]) as YAMLSeq;
    seq.items = value.map((x, i) => {
      let j = pick[i]!;
      if (j < 0 && i < olds.length && !used.has(i) && !pick.includes(i)) used.add((j = i));
      return mergeNode(doc, j >= 0 ? old.items[j] : undefined, x);
    });
    seq.flow = old.flow;
    n = seq;
  } else {
    n = doc.createNode(value) as Node;
    visit(n, { Seq: (_, q) => void created.add(q), Map: (_, q) => void created.add(q) });
    if (isSeq(n) || isMap(n)) created.add(n);
  }
  if (old && typeof old === "object") {
    const o = old as Node;
    n.commentBefore = o.commentBefore;
    n.comment = o.comment;
    n.spaceBefore = o.spaceBefore;
  }
  return n;
}

/** YAML text of a value (or node) as a block at `ind` (new lists of scalars in flow style), no trailing newline. Null renders as nothing (`key:`). */
export function dump(value: unknown, ind: string, step: string, eol = "\n"): string {
  const d = new YDoc(value);
  visit(d, { Seq: (_, n) => void ((created.has(n) || !isNode(value)) && n.items.every((x) => isScalar(x)) && (n.flow = true)) });
  return d
    .toString({ indent: step.length, lineWidth: 0, nullStr: "", flowCollectionPadding: false })
    .replace(/\n$/, "")
    .split("\n")
    .map((l) => (l ? ind + l : l))
    .join(eol);
}

const isEmptyColl = (v: unknown) => (Array.isArray(v) ? !v.length : isObj(v) && !Object.keys(v).length);
/** `key: value` lines at `ind`: scalars and empty collections inline, others as an indented block. */
function keyBlock(key: string, value: unknown, ind: string, step: string, eol: string) {
  const v = js(value);
  const n = isNode(value) ? value : null;
  if (v === null && !n?.comment && !n?.commentBefore) return `${ind}${key}:${eol}`;
  if ((typeof v !== "object" || v === null || isEmptyColl(v)) && !n?.commentBefore) return `${ind}${key}: ${dump(value, "", step).trim()}${eol}`;
  return `${ind}${key}:${eol}${dump(value, ind + step, step, eol)}${eol}`;
}

/** Indent unit of the file: the column of the first nested key, 2 by default. */
function stepOf(text: string, m: YAMLMap): string {
  for (const p of m.items as Pair<Node, Node>[]) {
    if (isMap(p.value) && !p.value.flow) {
      const c = p.value.items[0] as Pair<Node> | undefined;
      if (c?.key?.range && p.key?.range) return " ".repeat(Math.max(1, col(text, c.key.range[0]) - col(text, p.key.range[0])));
    }
  }
  return "  ";
}

/**
 * Replace the value of `key` in block mapping `m` (whole lines of the pair), insert it when missing
 * (before `before` when given and present, else after the last key), or remove it when `value` is undefined.
 */
function setPair(text: string, m: YAMLMap, key: string, value: unknown, step: string, before?: string, doc?: Document): string {
  if (m.flow) throw new PatchError(`flow-style mapping: edit in the YAML tab`);
  const eol = eolOf(text);
  const pair = get(m, key);
  if (pair) {
    if (value === undefined) return removePair(text, pair);
    // `key: # comment` on the key line stays there
    const keyLine = text.slice(pair.key!.range![1], lineEndIncl(text, pair.key!.range![1])).replace(/\r?\n$/, "");
    const kc = /^\s*:\s*(#.*)$/.exec(keyLine)?.[1];
    if (doc) {
      const old = pair.value as Node | null;
      if (kc && old?.commentBefore) {
        const [firstLine, ...rest] = old.commentBefore.split("\n");
        if (`#${firstLine}` === kc) old.commentBefore = rest.join("\n") || undefined;
      }
      value = mergeNode(doc, pair.value, value);
    }
    const from = lineStart(text, pair.key!.range![0]);
    const ind = text.slice(from, pair.key!.range![0]);
    if (ind.trim()) throw new PatchError(`unexpected layout of ${key}: edit in the YAML tab`);
    let end = pair.value?.range ? pair.value.range[1] : pair.key!.range![1];
    while (end > from && /\s/.test(text[end - 1]!)) end--;
    const block = keyBlock(key, value, ind, step, eol);
    return splice(text, from, lineEndIncl(text, end), kc && /^[^\n]*:\r?\n/.test(block.slice(ind.length)) ? block.replace(/:(\r?\n)/, `: ${kc}$1`) : block);
  }
  if (value === undefined) return text;
  const items = m.items as Pair<Node, Node>[];
  const first = items[0];
  if (!first?.key?.range) throw new PatchError("empty mapping: edit in the YAML tab");
  const ind = " ".repeat(col(text, first.key.range[0]));
  const anchor = before ? get(m, before) : undefined;
  let at: number;
  if (anchor) at = lineStart(text, anchor.key!.range![0]);
  else {
    const last = items[items.length - 1]!;
    let end = last.value?.range ? last.value.range[1] : last.key!.range![1];
    while (end > 0 && /\s/.test(text[end - 1]!)) end--;
    at = lineEndIncl(text, end);
  }
  const pre = at === text.length && !text.endsWith("\n") ? eol : "";
  return splice(text, at, at, pre + keyBlock(key, value, ind, step, eol));
}

function topMap(text: string) {
  const doc = parse(text);
  const err = docErrors(doc);
  if (err) throw new PatchError(`YAML error: ${err}`);
  if (!isMap(doc.contents)) throw new PatchError("top level is not a mapping");
  return { top: doc.contents, doc };
}

/** Top-level `name` / `run-name`: scalar edit, insert before `on:`, or remove when empty. */
export function setTopField(text: string, key: TopField, value: string): string {
  const { top } = topMap(text);
  const pair = get(top, key);
  const v = value.trim();
  if (pair) {
    const reason = lockReason(pair.value);
    if (reason) throw new PatchError(`${key} is ${reason}: edit in the YAML tab`);
    if (scalarStr(pair.value) === v) return text;
    if (!v) return removePair(text, pair);
    const [a, b] = pair.value!.range!;
    return splice(text, a, b, fmtScalar(v));
  }
  if (!v) return text;
  return setPair(text, top, key, v, stepOf(text, top), key === "name" ? (get(top, "run-name") ? "run-name" : "on") : "jobs");
}

/** Replace the whole `on:` value (triggers panel). */
export function setOn(text: string, on: unknown): string {
  const { top, doc } = topMap(text);
  const pair = get(top, "on");
  if (pair?.value && (isAlias(pair.value) || hasAlias(pair.value))) throw new PatchError("on: uses an alias or anchor: edit in the YAML tab");
  return setPair(text, top, "on", on, stepOf(text, top), "jobs", doc);
}

/** Replace (or insert / remove with undefined) a structured job key: `with`, `env`, `steps`, `secrets`. */
export function setJobBlock(text: string, id: string, key: BlockKey, value: unknown): string {
  const { job, jm, doc } = jobCtx(text, id);
  const cur = get(job, key)?.value;
  if (cur && (isAlias(cur) || hasAlias(cur))) throw new PatchError(`${key} of ${id} uses an alias or anchor: edit in the YAML tab`);
  if (value !== undefined && isEmptyColl(value) && key !== "steps") value = undefined;
  return setPair(text, job, key, value, stepOf(text, jm), undefined, doc);
}

export type NewJob = { runsOn?: string; uses?: string };

export function addJob(text: string, id: string, kind: string | NewJob = "ubuntu-latest"): string {
  const k: NewJob = typeof kind === "string" ? { runsOn: kind } : kind;
  const runsOn = k.runsOn || "ubuntu-latest";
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
  const block = (k.uses
    ? [`${ind}${id}:`, `${i2}uses: ${fmtScalar(k.uses)}`, `${i2}secrets: inherit`]
    : [`${ind}${id}:`, `${i2}runs-on: ${fmtScalar(runsOn)}`, `${i2}steps:`, `${i2}${step}- run: echo "TODO ${id}"`]
  ).join(eol) + eol;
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

export const FILE_NAME = /^[\w.-]+\.ya?ml$/;
export const callRef = (owner: string, repo: string, path: string, ref = "ci") => `${owner}/${repo}/${path}@${ref}`;

/** New reusable workflow in `ci` (spec §6.4). */
export function reusableTemplate(name: string): string {
  return `name: ${fmtScalar(name)}
on:
  workflow_call:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          ref: \${{ job.workflow_sha }}
          path: .ci
          sparse-checkout: scripts
      - run: echo "TODO build"
`;
}

/** New entry point on `branch` calling `uses` (spec §6.4); `manual` = workflow_dispatch, else push + pull_request on the branch. */
export function entryTemplate(name: string, branch: string, uses: string | null, manual: boolean): string {
  const on = manual ? "  workflow_dispatch:\n" : `  push:\n    branches: [${fmtScalar(branch)}]\n  pull_request:\n    branches: [${fmtScalar(branch)}]\n`;
  const job = uses ? `  ci:\n    uses: ${fmtScalar(uses)}\n    secrets: inherit\n` : `  ci:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "TODO ci"\n`;
  return `name: ${fmtScalar(name)}\non:\n${on}jobs:\n${job}`;
}

/** Path to a commentable item: [] = file, ["jobs", id], ["jobs", id, "steps", i], ["on", event], ["on", ev, "inputs", name]. */
export type CommentPath = (string | number)[];

/** Start of the line that holds the item at `path` (for a list item: its `-`); null when not found or in flow style. */
function itemLine(text: string, path: CommentPath): number | null {
  const doc = parse(text);
  if (docErrors(doc)) return null;
  let node: unknown = doc.contents;
  for (let i = 0; i < path.length; i++) {
    const seg = path[i]!;
    let at: number | undefined;
    if (typeof seg === "string") {
      if (!isMap(node) || node.flow) return null;
      const p = get(node, seg);
      if (!p?.key?.range) return null;
      at = p.key.range[0];
      node = p.value;
    } else {
      if (!isSeq(node) || node.flow) return null;
      const it = node.items[seg] as Node | undefined;
      if (!it?.range) return null;
      at = it.range[0];
      // back over spaces/newlines to the item's `-`
      let k = at - 1;
      while (k >= 0 && /\s/.test(text[k]!)) k--;
      if (text[k] === "-") at = k;
      node = it;
    }
    if (i === path.length - 1) return lineStart(text, at);
  }
  return null;
}

/** Comment lines right above `from` with the same indent as its line: [start, end) and their texts without `# `. */
function commentAbove(text: string, from: number, top: boolean) {
  const ind = top ? "" : /^[ \t]*/.exec(text.slice(from))![0];
  let start = from;
  const lines: string[] = [];
  if (top) {
    // file comment: the comment lines at the very top
    let at = 0;
    for (;;) {
      const end = lineEndIncl(text, at);
      const l = text.slice(at, end).replace(/\r?\n$/, "");
      if (at >= text.length || !/^#/.test(l)) break;
      lines.push(l.replace(/^# ?/, ""));
      at = end;
    }
    return { start: 0, end: at, lines, ind };
  }
  while (start > 0) {
    const prev = lineStart(text, start - 1);
    const l = text.slice(prev, start).replace(/\r?\n$/, "");
    if (!l.startsWith(ind + "#") || /^\s/.test(l.slice(ind.length))) break;
    lines.unshift(l.slice(ind.length).replace(/^# ?/, ""));
    start = prev;
  }
  return { start, end: from, lines, ind };
}

/** The comment of an item (lines above it), or of the file for `[]`. Null when the item can't be commented here. */
export function getComment(text: string, path: CommentPath): string | null {
  if (!path.length) return commentAbove(text, 0, true).lines.join("\n");
  const at = itemLine(text, path);
  return at === null ? null : commentAbove(text, at, false).lines.join("\n");
}

/** Replace the comment lines above an item (or at the top of the file); empty removes them. */
export function setComment(text: string, path: CommentPath, comment: string): string {
  const at = path.length ? itemLine(text, path) : 0;
  if (at === null) throw new PatchError("can't comment this item: edit in the YAML tab");
  const c = commentAbove(text, at, !path.length);
  const eol = eolOf(text);
  const body = comment.replace(/\s+$/, "");
  const out = body ? body.split(/\r?\n/).map((l) => `${c.ind}#${l ? " " + l : ""}`).join(eol) + eol : "";
  return splice(text, c.start, c.end, out);
}
