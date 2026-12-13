import { applyPatch, structuredPatch } from "diff";
import type { CiTree, PublishBody, PublishResult } from "@shared/schemas";
import { ApiError, errorText } from "@/api/client";
import { parseWorkflow } from "@shared/yaml/workflow";
import { CI, fileKey, fileName, LAYOUT_PATH } from "./model";

/** A ci file as loaded (`before`, null when new) and as edited (`after`, null when deleted). */
export type Changed = { path: string; before: string | null; after: string | null };

/** Created then deleted again is `null → null`, so it drops out with the unchanged files. */
const isChanged = (f: Changed) => f.after !== f.before;

export const publishBody = (changed: Changed[], baseHead: string, mode: PublishBody["mode"], message: string): PublishBody => ({
  files: changed.filter(isChanged).map((f) => ({ path: f.path, content: f.after })),
  baseHead,
  mode,
  message,
});

/** Job id → needs; empty for a new file, null when the YAML doesn't parse. */
const jobs = (text: string | null) => {
  if (!text) return new Map<string, string[]>();
  const p = parseWorkflow(text);
  return p.ok ? new Map(p.jobs.map((j) => [j.id, j.needs])) : null;
};
const minus = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));

/** One file's summary: added/removed jobs and needs changes, or a generic fallback. */
function summary(f: Changed): string {
  if (f.after === null) return `delete ${fileName(f.path)}`;
  const a = jobs(f.before), b = jobs(f.after);
  if (!a || !b) return `update ${fileName(f.path)}`;
  const added = minus([...b.keys()], [...a.keys()]), removed = minus([...a.keys()], [...b.keys()]);
  const parts = [added.length ? `add job ${added.join(", ")}` : "", removed.length ? `remove job ${removed.join(", ")}` : ""];
  for (const [id, needs] of b) {
    const old = a.get(id);
    if (!old) continue;
    const plus = minus(needs, old), drop = minus(old, needs);
    if (plus.length) parts.push(`${id} needs ${plus.join(", ")}`);
    if (drop.length) parts.push(`${id} drops ${drop.join(", ")}`);
  }
  return parts.filter(Boolean).join("; ") || `update ${fileName(f.path)}`;
}

const stem = (path: string) => fileName(path).replace(/\.(ya?ml|json)$/, "");

/** e.g. `ci(build): add job sign; package needs prepare`; several files: `ci(build, test): build: …; test: …`. */
export function defaultMessage(changed: Changed[]): string {
  const files = changed.filter(isChanged);
  const scope = files.map((f) => stem(f.path)).join(", ");
  const body = files.length === 1 ? summary(files[0]!) : files.map((f) => `${stem(f.path)}: ${summary(f)}`).join("; ");
  return `ci(${scope}): ${body}`.slice(0, 5000);
}

export type Rebased = { ok: true; text: string } | { ok: false; conflict: "deleted" | "overlap" };

/** Re-apply the local edit (original → edited) onto the fresh upstream text; null original = new file, null fresh = absent upstream. */
export function rebase(original: string | null, edited: string, fresh: string | null): Rebased {
  // new file (null, or "" for one put back after an upstream delete): fine while upstream still lacks it (or created the same text);
  // never merge into someone else's file
  if (!original) return fresh === null || fresh === edited ? { ok: true, text: edited } : { ok: false, conflict: "overlap" };
  if (fresh === null) return { ok: false, conflict: "deleted" };
  // upstream already has the edit (e.g. our own write whose response was lost)
  if (fresh === original || fresh === edited) return { ok: true, text: edited };
  const text = applyPatch(fresh, structuredPatch("a", "b", original, edited));
  return text === false ? { ok: false, conflict: "overlap" } : { ok: true, text };
}

/** `ci-graph.json` is written whole (spec 7.2): the regenerated layout replaces upstream's, new (`before: ""`) or not. */
export const rebaseFile = (f: Changed & { after: string }, fresh: string | null): Rebased =>
  f.path === LAYOUT_PATH ? { ok: true, text: f.after } : rebase(f.before, f.after, fresh);

export const compareUrl = (owner: string, repo: string, base: string, head: string) =>
  `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${base}...${head}`;

/** `base`: the text the user's edit was made on, so a later rebase re-applies the edit itself, not a revert of upstream's change. */
export type Conflict = { path: string; conflict: "deleted" | "overlap"; base: string | null };

/**
 * Rebase every edited ci workflow onto `fresh` (the layout file is regenerated from positions, so it is skipped).
 * A conflicting file keeps the user's text for a manual fix; one deleted upstream is put back as a new file so the edit isn't lost.
 * Throws when an edited file became unloadable upstream (binary or over 1 MB): it can't be merged, and putting it back would overwrite it.
 */
export function rebaseAll(changed: Changed[], fresh: CiTree): { tree: CiTree; texts: Record<string, string>; conflicts: Conflict[] } {
  const files = [...fresh.files], texts: Record<string, string> = {}, conflicts: Conflict[] = [];
  for (const f of changed) {
    if (f.path === LAYOUT_PATH || f.after === null) continue;
    const fk = fileKey({ branch: CI, path: f.path });
    if (fresh.skipped.includes(fk)) throw new Error(`${f.path} is now binary or over 1 MB in ${CI}: it can't be rebased. Revert your edits to it in the YAML tab to rebase the rest.`);
    const up = files.find((x) => x.branch === CI && x.path === f.path);
    const r = rebase(f.before, f.after, up?.text ?? null);
    if (!r.ok) conflicts.push({ path: f.path, conflict: r.conflict, base: f.before });
    if (!up) files.push({ branch: CI, path: f.path, text: "", oid: "" });
    texts[fk] = r.ok ? r.text : f.after;
  }
  return { tree: { ...fresh, files }, texts, conflicts };
}

/** What the publish screen shows after Write. */
export type Outcome =
  | { kind: "done"; result: PublishResult }
  | { kind: "stale"; head: string | null }
  | { kind: "protected"; message: string }
  /** `mode`: what was written (set by the caller), since the radio can change before Reload. */
  | { kind: "unknown"; mode?: PublishBody["mode"] }
  | { kind: "error"; text: string };

/** Write response (result or thrown error) → banner. A failed fetch or an unreadable 2xx body leaves the write outcome unknown. */
export function outcomeOf(r: { result: PublishResult | null } | { error: unknown }): Outcome {
  if ("result" in r) return r.result?.url ? { kind: "done", result: r.result } : { kind: "unknown" };
  const e = r.error;
  if (e instanceof ApiError) {
    if (e.status === 409 && e.body?.error === "stale") return { kind: "stale", head: typeof e.body.head === "string" ? e.body.head : null };
    if (e.status === 409 && e.body?.error === "protected") return { kind: "protected", message: e.message };
    return { kind: "error", text: errorText(e) };
  }
  // fetch() rejects with a TypeError when the request or response was lost on the network
  return e instanceof TypeError ? { kind: "unknown" } : { kind: "error", text: errorText(e) };
}
