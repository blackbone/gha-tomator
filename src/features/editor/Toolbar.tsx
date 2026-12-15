import { useState } from "react";
import { useReactFlow } from "@xyflow/react";
import type { CiFile } from "@shared/schemas";
import { Button, Input, Select } from "@/components/ui";
import { callRef, JOB_ID } from "@shared/yaml/workflow";
import { CI, fileKey, LAYOUT_PATH, nodeId, NH, NW, splitNode } from "./model";
import { branchOf, useEditor, writableBranches, type EditorStore } from "./store";

/**
 * Delete jobs after one confirmation. A job whose outputs another selected job references fails until that job is gone,
 * so failed ones are retried while each round deletes something; what still fails keeps its `PatchError` in `error`.
 */
export function confirmDeleteJobs(store: EditorStore, ids: string[]) {
  const names = ids.map((id) => splitNode(id).job).join(", ");
  if (!window.confirm(`Delete ${ids.length === 1 ? "job" : "jobs"} ${names}? Their ids are also removed from needs of other jobs.`)) return;
  for (let left = ids; left.length; ) {
    const failed = left.filter((id) => !store.deleteJob(id).ok);
    if (failed.length === left.length) break;
    left = failed;
  }
}

/** "+ Workflow", "+ Job" inline form, "Delete job" for the selection, "Auto layout" and the "Pin layout" toggle. Rendered only with push permission. */
export function Toolbar({ store, files, owner = "", repo = "", onNewWorkflow }: { store: EditorStore; files: CiFile[]; owner?: string; repo?: string; onNewWorkflow?: () => void }) {
  const selection = useEditor(store, (s) => s.selection);
  const pinned = useEditor(store, (s) => s.pinned);
  const tree = useEditor(store, (s) => s.tree);
  const deleted = useEditor(store, (s) => s.deleted);
  const { getInternalNode, getZoom, setCenter } = useReactFlow();
  // uses: "" = runs-on job, else the ci workflow path to call
  const [form, setForm] = useState<{ id: string; runsOn: string; uses: string } | null>(null);
  const writable = writableBranches(tree);
  const editable = (fk?: string) => !!fk && writable.has(branchOf(fk)) && !deleted.has(fk);
  const live = files.filter((f) => !deleted.has(fileKey(f)));
  const firstCi = live.find((f) => f.branch === CI);
  const target = editable(selection.fileKey) ? selection.fileKey! : firstCi && fileKey(firstCi);
  const selectedJob = editable(selection.fileKey) ? selection.nodeId : undefined;
  const ciPaths = live.filter((f) => f.branch === CI).map((f) => f.path);
  const noTarget = live.length ? "select a file to add a job to" : "add a workflow first";

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (!form || !target) return;
    const id = form.id.trim();
    if (!store.addJob(target, id, form.uses ? { uses: callRef(owner, repo, form.uses) } : { runsOn: form.runsOn.trim() || undefined }).ok) return;
    const nid = nodeId(target, id);
    store.select({ fileKey: target, nodeId: nid });
    setForm(null);
    // the node exists after the canvas re-renders from the new text
    requestAnimationFrame(() => {
      const n = getInternalNode(nid);
      if (n) void setCenter(n.internals.positionAbsolute.x + NW / 2, n.internals.positionAbsolute.y + NH / 2, { zoom: getZoom(), duration: 300 });
    });
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {onNewWorkflow && (
        <Button size="sm" title="New workflow file" onClick={onNewWorkflow}>
          + Workflow
        </Button>
      )}
      {form ? (
        <form
          onSubmit={add}
          toolname="add_job"
          tooldescription={`Fill the Add job form: adds a job to ${target ?? "the selected workflow"} in the local editor draft. The user reviews and clicks Add; nothing is published until the user publishes.`}
          className="flex items-center gap-1.5"
          aria-label={`New job in ${target ?? ""}`}
        >
          <Input
            autoFocus
            required
            aria-label="Job id"
            name="id"
            toolparamdescription="Job id: letters, digits, _ and -; starts with a letter or _; unique in the workflow"
            placeholder="job-id"
            title="Letters, digits, _ and -; starts with a letter or _"
            className="w-32 mono"
            value={form.id}
            onChange={(e) => setForm({ ...form, id: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setForm(null)}
          />
          <Select aria-label="Job kind" name="uses" toolparamdescription={`Job kind: empty for a runs-on job, or a ${CI} workflow path to call as a reusable workflow job`} className="text-[12px] py-0.5 w-40" value={form.uses} onChange={(e) => setForm({ ...form, uses: e.target.value })}>
            <option value="">runs-on job</option>
            {ciPaths.map((p) => <option key={p} value={p}>{`calls ${p.replace(".github/workflows/", "")}`}</option>)}
          </Select>
          {!form.uses && <Input aria-label="runs-on" name="runsOn" toolparamdescription="Runner label for runs-on, e.g. ubuntu-latest; empty uses the default" placeholder="ubuntu-latest" className="w-36 mono" value={form.runsOn} onChange={(e) => setForm({ ...form, runsOn: e.target.value })} />}
          <Button type="submit" size="sm" disabled={!JOB_ID.test(form.id.trim())}>Add</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
        </form>
      ) : (
        <>
          <Button size="sm" disabled={!target} title={target ? `Add a job to ${target}` : noTarget} onClick={() => setForm({ id: "", runsOn: "", uses: "" })}>
            + Job
          </Button>
          {!target && <span className="text-[11px] text-fg-subtle">{noTarget}</span>}
        </>
      )}
      <Button size="sm" variant="danger" disabled={!selectedJob} onClick={() => selectedJob && confirmDeleteJobs(store, [selectedJob])}>
        Delete job
      </Button>
      <Button size="sm" title="Drop all positions and place every node automatically" onClick={() => store.autoLayout()}>
        Auto layout
      </Button>
      <Button size="sm" variant={pinned ? "primary" : "default"} aria-pressed={pinned} title={`Publish positions to ${LAYOUT_PATH}`} onClick={() => store.setPinned(!pinned)}>
        Pin layout
      </Button>
    </div>
  );
}

/** Inline banner for a rejected action (cycle, referenced outputs, …); cleared by the next successful action or ×. */
export function ErrorBanner({ store }: { store: EditorStore }) {
  const error = useEditor(store, (s) => s.error);
  if (!error) return null;
  return (
    <div role="alert" className="absolute left-1/2 bottom-4 z-10 -translate-x-1/2 max-w-[min(560px,90%)] flex items-start gap-2 rounded-md border border-bad/40 bg-bad/10 px-2.5 py-2 text-[12px] leading-snug text-bad backdrop-blur">
      <span className="whitespace-pre-line mono">{error}</span>
      <button type="button" aria-label="Dismiss" className="ml-auto text-bad/80 hover:text-bad" onClick={() => store.clearError()}>×</button>
    </div>
  );
}
