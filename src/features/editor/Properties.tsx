import { useMemo } from "react";
import { X } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { validateWorkflow } from "@/lib/yaml/validate";
import { parseWorkflow, type EditField } from "@/lib/yaml/workflow";
import { CI, fileName, nodeId, splitNode } from "./model";
import { blockReason, FIELDS, readonlyFacts, splitFileKey } from "./properties-lib";
import { useEditor, type EditorStore } from "./store";

const caption = "text-[12px] text-fg-muted";
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * Right column of the editor: properties of the selected job (§6.3 item 6, editable fields per §7.2),
 * or a summary of the selected file. `onDelete` is the toolbar's "Delete job" action.
 */
export function Properties({ store, canWrite, onDelete }: { store: EditorStore; canWrite: boolean; onDelete: (id: string) => void }) {
  const selection = useEditor(store, (s) => s.selection);
  const fk = selection.nodeId ? splitNode(selection.nodeId).fk : selection.fileKey;
  const text = useEditor(store, (s) => (fk ? s.texts[fk] : undefined));
  const parsed = useMemo(() => (text === undefined ? null : parseWorkflow(text)), [text]);

  if (!fk || text === undefined || !parsed) return <p className={`p-4 ${caption}`}>Select a job to see its properties.</p>;
  const { branch, path } = splitFileKey(fk);
  const readonly = branch !== CI;
  const jobId = selection.nodeId && splitNode(selection.nodeId).job;
  const job = parsed.ok && jobId ? parsed.jobs.find((j) => j.id === jobId) : undefined;
  if (!job) return <FileSummary path={path} branch={branch} text={text} jobs={parsed.ok ? parsed.jobs.length : 0} />;
  const id = nodeId(fk, job.id);
  const ctx = { readonly, canWrite };
  const needsBlocked = blockReason(job, "needs", ctx);

  return (
    <div className="flex flex-col">
      <Header title={job.id} sub={`${branch}: ${fileName(path)}`} />
      <div className="px-4 py-3.5 flex flex-col gap-3 text-[13px]">
        {FIELDS.map(({ field, value }) => (
          <Field key={field} id={id} field={field} value={value(job) ?? ""} blocked={blockReason(job, field, ctx)} store={store} />
        ))}
        <div className="flex flex-col gap-1.5">
          <span className={caption}>needs (arrows on canvas)</span>
          {job.needs.length ? (
            <ul className="flex gap-1.5 flex-wrap" title={needsBlocked}>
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
        <div className="border-t border-border-soft pt-3 flex flex-col gap-1.5">
          <span className={caption}>Read-only · edit in the YAML tab</span>
          {readonlyFacts(job).map((f) => (
            <span key={f} className="mono text-[12px] break-all">{f}</span>
          ))}
        </div>
        {!readonly && canWrite && (
          <Button variant="danger" size="sm" className="self-start" onClick={() => onDelete(id)}>Delete job</Button>
        )}
      </div>
    </div>
  );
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
function Field({ id, field, value, blocked, store }: { id: string; field: EditField; value: string; blocked?: string; store: EditorStore }) {
  const inputId = `prop-${field}`;
  const hintId = `${inputId}-hint`;
  const commit = (el: HTMLInputElement) => {
    if (el.value !== value && !store.setField(id, field, el.value).ok) el.value = value;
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

function FileSummary({ path, branch, text, jobs }: { path: string; branch: string; text: string; jobs: number }) {
  const issues = useMemo(() => validateWorkflow(path, text), [path, text]);
  return (
    <div className="flex flex-col">
      <Header title={fileName(path)} sub={branch} />
      <div className="px-4 py-3.5 flex flex-col gap-2 text-[13px]">
        <span className="mono text-[12px] break-all">{path}</span>
        <span className={caption}>{plural(jobs, "job")}{branch !== CI && " · read-only"}</span>
        {issues.length ? (
          <ul aria-label="Validation issues" className="flex flex-col gap-1 text-[12px] text-bad">
            {issues.map((i, n) => <li key={n}>{i.message}</li>)}
          </ul>
        ) : (
          <span className="text-[12px] text-ok">No validation issues</span>
        )}
      </div>
    </div>
  );
}
