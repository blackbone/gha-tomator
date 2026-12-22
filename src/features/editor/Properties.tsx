import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { plural } from "@/lib/utils";
import { validateWorkflow } from "@shared/yaml/validate";
import { callRef, getComment, parseUses, parseWorkflow, type EditField, type JobInfo } from "@shared/yaml/workflow";
import { CI, fileKey, fileLayout, fileName, nodeId, repoJobScope, splitNode } from "./model";
import { OpenAsGraph, type RepoCtx } from "./External";
import { blockReason, commitDraft, fieldsOf, readonlyFacts, splitFileKey } from "./properties-lib";
import { useEditor, writableBranches, type EditorStore } from "./store";
import { normalizeOn, runNameMissing, Triggers } from "./Triggers";
import { ActionSearch, SearchButton, useActionHints } from "./ActionSearch";
import { caption, Comment, IconX, KV, moved, show, Small, Txt } from "./widgets";

/**
 * Right column of the editor (spec §6.4): the selected job (fields, needs, with/secrets or env/steps),
 * or the selected file (name, run-name, triggers, inputs, delete). `onDelete` is the toolbar's "Delete job" action.
 */
export function Properties({ store, canWrite, onDelete, owner = "", repo = "", repoCtx }: { store: EditorStore; canWrite: boolean; onDelete: (id: string) => void; owner?: string; repo?: string; repoCtx?: RepoCtx }) {
  const selection = useEditor(store, (s) => s.selection);
  const tree = useEditor(store, (s) => s.tree);
  const texts = useEditor(store, (s) => s.texts);
  const fk = selection.nodeId ? splitNode(selection.nodeId).fk : selection.fileKey;
  const text = fk ? texts[fk] : undefined;
  // the canvas already parsed this text: reuse its cached result
  const layout = useMemo(() => fileLayout(text ?? ""), [text]);

  if (!fk || text === undefined)
    return (
      <div className={`p-4 flex flex-col gap-1.5 ${caption}`}>
        {/* decorative (spec §6): no spoken label, the instructions below stay the content */}
        <img src="/tomator/tomator-editor.webp" alt="" width={80} height={80} decoding="async" className="w-20 h-20 mb-1 self-center" />
        <span>Select a job to see its properties.</span>
        <span className="text-fg-subtle">Click a file frame (or a file on the left) to edit its name and triggers.</span>
        <span className="text-fg-subtle">Drag from a job's right handle to another job to add needs.</span>
      </div>
    );
  const { branch, path } = splitFileKey(fk);
  const readonly = !writableBranches(tree).has(branch);
  const jobId = selection.nodeId && splitNode(selection.nodeId).job;
  const job = jobId ? layout.jobs.find((j) => j.id === jobId) : undefined;
  const ciFiles = (tree?.files ?? []).filter((f) => f.branch === CI && fileKey(f) in texts);
  if (!job) return <FilePanel store={store} fk={fk} text={text} jobs={layout.jobs.length} readonly={readonly} canWrite={canWrite} defaultBranch={tree?.defaultBranch ?? ""} callers={callersOf(texts, owner, repo, branch === CI ? path : null)} />;
  const id = nodeId(fk, job.id);
  const ctx = { readonly, canWrite };
  const needsBlocked = blockReason(job, "needs", ctx);
  const refs = ciFiles.map((f) => callRef(owner, repo, f.path));
  // inputs of the called ci workflow: hints and missing-required flags for `with`
  const called = parseUses(job.uses);
  const calledText = called && called.ref === CI ? texts[fileKey({ branch: CI, path: called.path })] : undefined;
  const hints = inputsOf(calledText);

  return (
    <div className="flex flex-col">
      <Header title={job.id} sub={`${branch}: ${fileName(path)}`} />
      <div className="px-4 py-3.5 flex flex-col gap-3 text-[13px]">
        <Comment label="Job comment" value={getComment(text, ["jobs", job.id])} disabled={readonly || !canWrite} onCommit={(v) => store.setComment(fk, ["jobs", job.id], v)} />
        {fieldsOf(job).map(({ field, value }) => (
          <Field key={field} id={id} field={field} value={value(job) ?? ""} blocked={blockReason(job, field, ctx)} store={store} list={field === "uses" ? "ci-refs" : undefined} />
        ))}
        {repoCtx && <OpenAsGraph store={store} uses={job.uses} scope={() => repoJobScope(texts, owner, repo, fk, job)} ctx={repoCtx} />}
        <datalist id="ci-refs">{refs.map((r) => <option key={r} value={r} />)}</datalist>
        <div className="flex flex-col gap-1.5">
          <span className={caption}>needs (arrows on canvas)</span>
          {job.needs.length ? (
            <ul aria-label="needs" className="flex gap-1.5 flex-wrap" title={needsBlocked}>
              {job.needs.map((n) => (
                <li key={n} className="mono text-[12px] border border-border rounded-full pl-2.5 pr-1 py-px flex items-center gap-1">
                  {n}
                  <button
                    type="button"
                    aria-label={`Remove needs ${n}`}
                    disabled={!!needsBlocked}
                    onClick={() => store.disconnect(nodeId(fk, n), id)}
                    className="rounded-full p-0.5 text-fg-muted hover:text-fg hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <X size={12} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-[12px] text-fg-subtle">none</span>
          )}
        </div>
        {job.uses ? (
          <>
            <KV label="with" value={job.with} disabled={!!blockReason(job, "with", ctx)} hints={hints} onChange={(v) => store.setJobBlock(id, "with", v)} />
            <label className="flex items-center gap-2 text-[12px]">
              <input type="checkbox" checked={job.secretsInherit} disabled={!!blockReason(job, "secrets", ctx)} onChange={(e) => store.setJobBlock(id, "secrets", e.target.checked ? "inherit" : undefined)} />
              <span className="mono">secrets: inherit</span>
            </label>
          </>
        ) : (
          <>
            <KV label="env" value={job.envMap} disabled={!!blockReason(job, "env", ctx)} onChange={(v) => store.setJobBlock(id, "env", v)} />
            <Steps
              job={job}
              disabled={!!blockReason(job, "steps", ctx)}
              onChange={(v) => store.setJobBlock(id, "steps", v)}
              comment={(i) => getComment(text, ["jobs", job.id, "steps", i])}
              setComment={(i, v) => store.setComment(fk, ["jobs", job.id, "steps", i], v)}
              open={repoCtx && ((s) => <OpenAsGraph store={store} uses={s.uses} scope={() => repoJobScope(texts, owner, repo, fk, job, s)} ctx={repoCtx} />)}
            />
          </>
        )}
        {readonlyFacts(job).length > 0 && (
          <div className="border-t border-border-soft pt-3 flex flex-col gap-1.5">
            <span className={caption}>Read-only · edit in the YAML tab</span>
            {readonlyFacts(job).map((f) => (
              <span key={f} className="mono text-[12px] break-all">{f}</span>
            ))}
          </div>
        )}
        {!readonly && canWrite && (
          <Button variant="danger" size="sm" className="self-start" onClick={() => onDelete(id)}>Delete job</Button>
        )}
      </div>
    </div>
  );
}

/** `workflow_call.inputs` of a workflow text as KV hints. */
function inputsOf(text: string | undefined) {
  if (!text) return undefined;
  const p = parseWorkflow(text);
  if (!p.ok) return undefined;
  const call = normalizeOn(p.on).workflow_call as { inputs?: Record<string, { required?: boolean; description?: string } | null> } | null | undefined;
  return Object.entries(call?.inputs ?? {}).map(([key, c]) => ({ key, required: c?.required === true, description: c?.description }));
}

/** Files (other than the ci file itself) whose jobs call `ci:<path>`. */
function callersOf(texts: Record<string, string>, owner: string, repo: string, path: string | null): string[] {
  if (!path) return [];
  return Object.entries(texts).flatMap(([k, t]) => {
    const p = parseWorkflow(t);
    if (!p.ok) return [];
    return p.jobs.some((j) => {
      const u = parseUses(j.uses);
      return u && u.path === path && u.ref === CI && u.owner.toLowerCase() === owner.toLowerCase() && u.repo.toLowerCase() === repo.toLowerCase();
    })
      ? [k]
      : [];
  });
}

function Header({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="px-4 py-3 border-b border-border bg-panel flex items-center gap-2 min-w-0">
      <span className="font-semibold truncate">{title}</span>
      <span className="mono text-[11px] text-fg-muted truncate">{sub}</span>
    </div>
  );
}

/** Commits on blur/Enter (only when changed), Escape reverts; a rejected edit reverts too (the store keeps the error). */
function Field({ id, field, value, blocked, store, list }: { id: string; field: EditField; value: string; blocked?: string; store: EditorStore; list?: string }) {
  const inputId = `prop-${field}`;
  const hintId = `${inputId}-hint`;
  const commit = (el: HTMLInputElement) => {
    el.value = commitDraft(el.value, value, (v) => store.setField(id, field, v).ok);
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className={caption}>{field}</label>
      <Input
        // remount on a new job or an outside change of the value (YAML tab, rebase) so the draft never goes stale
        key={`${id}:${value}`}
        id={inputId}
        defaultValue={value}
        placeholder="—"
        disabled={!!blocked}
        title={blocked}
        list={list}
        aria-describedby={blocked ? hintId : undefined}
        inputMode={field === "timeout-minutes" ? "numeric" : undefined}
        className={field === "name" ? undefined : field === "timeout-minutes" ? "w-24" : "mono text-[12px]"}
        onBlur={(e) => commit(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") {
            e.currentTarget.value = value;
            e.currentTarget.blur();
          }
        }}
      />
      {blocked && <span id={hintId} className="text-[11px] text-fg-subtle">{blocked}</span>}
    </div>
  );
}

type Step = Record<string, unknown>;

/** Steps list: name + run (multi-line) or uses + with; add (run / uses), delete, reorder. Other step keys are kept. */
function Steps({ job, disabled, onChange, comment, setComment, open }: { job: JobInfo; disabled: boolean; onChange: (steps: Step[]) => void; comment: (i: number) => string | null; setComment: (i: number, v: string) => void; open?: (s: Step) => React.ReactNode }) {
  const steps = job.stepList ?? [];
  const put = (i: number, k: string, v: unknown) =>
    onChange(steps.map((s, j) => (j !== i ? s : Object.fromEntries(Object.entries({ ...s, [k]: v }).filter(([, x]) => x !== undefined && x !== "")))));
  return (
    <div className="flex flex-col gap-1.5">
      <span className={caption}>steps</span>
      {!steps.length && <span className="text-[12px] text-fg-subtle">no steps: a job needs at least one</span>}
      {steps.map((s, i) => (
        <div key={i} className="border border-border-soft rounded-md px-2 py-1.5 flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-fg-subtle w-4">{i + 1}</span>
            <Txt aria-label={`step ${i + 1} name`} placeholder="name" className="flex-1" value={show(s.name)} disabled={disabled} onCommit={(v) => put(i, "name", v || undefined)} />
            <Small label={`Move step ${i + 1} up`} disabled={disabled || !i} onClick={() => onChange(moved(steps, i, -1))}>↑</Small>
            <Small label={`Move step ${i + 1} down`} disabled={disabled || i === steps.length - 1} onClick={() => onChange(moved(steps, i, 1))}>↓</Small>
            <IconX label={`Remove step ${i + 1}`} disabled={disabled} onClick={() => onChange(steps.filter((_, j) => j !== i))} />
          </div>
          <Comment label={`step ${i + 1} comment`} value={comment(i)} disabled={disabled} onCommit={(v) => setComment(i, v)} />
          {"uses" in s ? (
            <>
              <UsesStep n={i + 1} step={s} disabled={disabled} onChange={(v) => onChange(steps.map((x, j) => (j === i ? v : x)))} />
              {open?.(s)}
            </>
          ) : (
            <Txt multiline aria-label={`step ${i + 1} run`} placeholder="run" value={show(s.run)} disabled={disabled} onCommit={(v) => put(i, "run", v)} />
          )}
          {Object.keys(s).some((k) => !["name", "run", "uses", "with"].includes(k)) && (
            <span className="text-[11px] text-fg-subtle mono">also: {Object.keys(s).filter((k) => !["name", "run", "uses", "with"].includes(k)).join(", ")}</span>
          )}
        </div>
      ))}
      {!disabled && (
        <div className="flex gap-1.5">
          <Button size="sm" onClick={() => onChange([...steps, { run: `echo "TODO"` }])}>+ run step</Button>
          <Button size="sm" onClick={() => onChange([...steps, { uses: "actions/checkout@v4" }])}>+ uses step</Button>
        </div>
      )}
    </div>
  );
}

/** `uses` + `with` of a step; inputs of the action as `with` hints; catalog search replaces `uses` and adds its required inputs. */
function UsesStep({ n, step, disabled, onChange }: { n: number; step: Step; disabled: boolean; onChange: (s: Step) => void }) {
  const hints = useActionHints(step.uses);
  const [search, setSearch] = useState(false);
  const w = step.with && typeof step.with === "object" ? (step.with as Record<string, unknown>) : undefined;
  const set = (k: string, v: unknown) => onChange(Object.fromEntries(Object.entries({ ...step, [k]: v }).filter(([, x]) => x !== undefined && x !== "")));
  return (
    <>
      <div className="flex items-center gap-1">
        <Txt aria-label={`step ${n} uses`} placeholder="actions/checkout@v4" className="flex-1" value={show(step.uses)} disabled={disabled} onCommit={(v) => set("uses", v)} />
        {!disabled && <SearchButton label={`Search action for step ${n}`} onClick={() => setSearch(!search)} />}
      </div>
      {search && <ActionSearch onClose={() => setSearch(false)} onPick={(uses, keys) => {
        const nw = { ...w, ...Object.fromEntries(keys.filter((k) => !(k in (w ?? {}))).map((k) => [k, ""])) };
        onChange(Object.fromEntries(Object.entries({ ...step, uses, with: Object.keys(nw).length ? nw : undefined }).filter(([, x]) => x !== undefined)));
      }} />}
      <KV label={`step ${n} with`} value={w} hints={hints} disabled={disabled} onChange={(v) => set("with", Object.keys(v).length ? v : undefined)} />
    </>
  );
}

/** File selected, no job: name, run-name, triggers and inputs, validation, delete. */
function FilePanel({ store, fk, text, jobs, readonly, canWrite, defaultBranch, callers }: { store: EditorStore; fk: string; text: string; jobs: number; readonly: boolean; canWrite: boolean; defaultBranch: string; callers: string[] }) {
  const { branch, path } = splitFileKey(fk);
  const issues = useMemo(() => validateWorkflow(path, text), [path, text]);
  const p = useMemo(() => parseWorkflow(text), [text]);
  const deleted = useEditor(store, (s) => s.deleted.has(fk));
  const off = readonly || !canWrite;
  const del = () => {
    const msg = callers.length ? `${fileName(path)} is called from:\n${callers.join("\n")}\nDelete it anyway?` : `Delete ${branch}:${path}?`;
    if (window.confirm(msg)) store.deleteFile(fk);
  };
  const missing = p.ok ? runNameMissing(p.on, p.runName) : [];
  const dispatchOffDefault = p.ok && branch !== CI && branch !== defaultBranch && "workflow_dispatch" in normalizeOn(p.on);
  return (
    <div className="flex flex-col">
      <Header title={fileName(path)} sub={branch} />
      <div className="px-4 py-3.5 flex flex-col gap-3 text-[13px]">
        <span className="mono text-[12px] break-all">{path}</span>
        <span className={caption}>{plural(jobs, "job")}{readonly && " · read-only"}{branch !== CI && " · entry point"}</span>
        {deleted ? (
          <div className="flex items-center gap-2 text-[12px] text-warn">
            Marked for deletion.
            <Button size="sm" onClick={() => store.restoreFile(fk)}>Restore</Button>
          </div>
        ) : p.ok ? (
          <>
            <label className="flex flex-col gap-1">
              <span className={caption}>file comment</span>
              <Comment label="File comment" value={getComment(text, [])} disabled={off} onCommit={(v) => store.setComment(fk, [], v)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className={caption}>name</span>
              <Txt aria-label="Workflow name" value={p.name ?? ""} disabled={off || !!p.topLocked.name} title={p.topLocked.name} onCommit={(v) => store.setTopField(fk, "name", v)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className={caption}>run-name</span>
              <Txt aria-label="run-name" placeholder="build ${{ inputs.target }}" value={p.runName ?? ""} disabled={off || !!p.topLocked["run-name"]} title={p.topLocked["run-name"]} onCommit={(v) => store.setTopField(fk, "run-name", v)} />
              {missing.length > 0 && <span className="text-[11px] text-warn">run-name doesn't show inputs {missing.join(", ")}: past runs won't show them</span>}
            </label>
            {p.onLocked ? (
              <span className="text-[12px] text-fg-subtle">{p.onLocked}: edit triggers in the YAML tab</span>
            ) : (
              <Triggers on={p.on} disabled={off} onChange={(on) => store.setOn(fk, on)} comments={{ get: (path) => getComment(text, path), set: (path, v) => store.setComment(fk, path, v) }} />
            )}
            {dispatchOffDefault && <span className="text-[11px] text-warn">Manual runs need this file on {defaultBranch} too.</span>}
          </>
        ) : null}
        {issues.length ? (
          <ul aria-label="Validation issues" className="flex flex-col gap-1 text-[12px] text-bad">
            {issues.map((i, n) => <li key={n}>{i.message}</li>)}
          </ul>
        ) : (
          <span className="text-[12px] text-ok">No validation issues</span>
        )}
        {!off && !deleted && (
          <Button variant="danger" size="sm" className="self-start" onClick={del}>Delete workflow</Button>
        )}
      </div>
    </div>
  );
}
