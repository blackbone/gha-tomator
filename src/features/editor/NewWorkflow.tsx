import { useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { callRef, entryTemplate, FILE_NAME, reusableTemplate } from "@shared/yaml/workflow";
import { CI, fileKey } from "./model";
import { useEditor, writableBranches, type EditorStore } from "./store";

/** "New workflow" dialog (spec §6.4): branch, file name, name; ci → reusable template, entry branch → trigger preset + called ci workflow. */
export function NewWorkflow({ store, owner, repo, branch: initial, onClose }: { store: EditorStore; owner: string; repo: string; branch: string; onClose: () => void }) {
  const tree = useEditor(store, (s) => s.tree!);
  const texts = useEditor(store, (s) => s.texts);
  const branches = [...writableBranches(tree)];
  const ciFiles = tree.files.filter((f) => f.branch === CI && fileKey(f) in texts).map((f) => f.path);
  const [branch, setBranch] = useState(branches.includes(initial) ? initial : CI);
  const [file, setFile] = useState("");
  const [name, setName] = useState("");
  const [manual, setManual] = useState(false);
  const [calls, setCalls] = useState(ciFiles[0] ?? "");
  const entry = branch !== CI;
  const path = `.github/workflows/${file.trim()}`;
  const exists = fileKey({ branch, path }) in texts;
  const bad = !FILE_NAME.test(file.trim()) ? "file name: letters, digits, . _ -, ending .yml" : exists ? `${file.trim()} already exists in ${branch}` : null;

  function create(e: React.FormEvent) {
    e.preventDefault();
    if (bad) return;
    const n = name.trim() || file.trim().replace(/\.ya?ml$/, "");
    const text = entry ? entryTemplate(n, branch, calls ? callRef(owner, repo, calls) : null, manual) : reusableTemplate(n);
    if (store.addFile(branch, path, text).ok) onClose();
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="New workflow" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <form
        onSubmit={create}
        toolname="new_workflow"
        tooldescription="Fill the New workflow form: adds a workflow file to the local editor draft. The user reviews and clicks Create; nothing is published until the user publishes."
        className="w-[420px] max-w-full bg-panel border border-border rounded-lg p-4 flex flex-col gap-3 text-[13px]">
        <h2 className="m-0 text-[15px] font-semibold">New workflow</h2>
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          Branch
          <Select name="branch" toolparamdescription={`Branch to add the file to: ${CI} for a reusable workflow, any other listed branch for an entry point`} value={branch} onChange={(e) => setBranch(e.target.value)}>
            {branches.map((b) => <option key={b} value={b}>{b === CI ? `${CI} (reusable workflow)` : `${b} (entry point)`}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          File name
          <Input autoFocus required name="file" toolparamdescription="File name in .github/workflows: letters, digits, . _ -, ending .yml" className="mono" placeholder={entry ? "checks.yml" : "build.yml"} value={file} onChange={(e) => setFile(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          name:
          <Input name="name" toolparamdescription="Optional workflow name: value; defaults to the file name without .yml" placeholder={file.replace(/\.ya?ml$/, "") || "build"} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {entry && (
          <>
            <fieldset className="border-0 p-0 m-0 flex flex-col gap-1 text-[12px]">
              <legend className="text-xs text-fg-muted mb-1">Runs on</legend>
              <label className="flex items-center gap-2"><input type="radio" name="trigger" value="push" toolparamdescription="When the entry workflow runs: push for pushes and pull requests to the branch, manual for workflow_dispatch" checked={!manual} onChange={() => setManual(false)} /> push and pull requests to <span className="mono">{branch}</span></label>
              <label className="flex items-center gap-2"><input type="radio" name="trigger" value="manual" toolparamdescription="When the entry workflow runs: push for pushes and pull requests to the branch, manual for workflow_dispatch" checked={manual} onChange={() => setManual(true)} /> manual run (workflow_dispatch)</label>
            </fieldset>
            <label className="flex flex-col gap-1 text-xs text-fg-muted">
              Calls ci workflow
              <Select name="calls" toolparamdescription={`${CI} workflow the entry workflow calls, or empty for a plain job`} value={calls} onChange={(e) => setCalls(e.target.value)}>
                {ciFiles.map((p) => <option key={p} value={p}>{p.replace(".github/workflows/", "")}</option>)}
                <option value="">none (plain job)</option>
              </Select>
            </label>
            {!ciFiles.length && <span className="text-[12px] text-warn">No ci workflows yet: create one in {CI} first to call it from here.</span>}
          </>
        )}
        {file && bad && <span className="text-[12px] text-bad">{bad}</span>}
        <div className="flex gap-2 justify-end">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!!bad}>Create</Button>
        </div>
      </form>
    </div>
  );
}
