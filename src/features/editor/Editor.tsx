import { lazy, Suspense, useMemo, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { useMatch, useNavigate } from "react-router";
import { structuredPatch } from "diff";
import type { CiFile, CiTree } from "@shared/schemas";
import { api } from "@/api/client";
import { ErrorText } from "@/components/ErrorText";
import { Page } from "@/components/Layout";
import { Alert, Button, Empty } from "@/components/ui";
import { useBranchParam, useRepo, useRepoParams } from "@/features/repo";
import { cn, plural } from "@/lib/utils";
import { Canvas } from "./Canvas";
import { ExternalCanvas, ExternalProps, GraphBar } from "./External";
import { FileList } from "./FileList";
import { CI, ciPathsOf, fileKey } from "./model";
import { Properties } from "./Properties";
import { Publish } from "./Publish";
import { NewWorkflow } from "./NewWorkflow";
import { RunsPanel } from "./RunsPanel";
import { createEditorStore, useEditor, writableBranches, type ChangedFile, type EditorStore } from "./store";
import { confirmDeleteJobs, ErrorBanner, Toolbar } from "./Toolbar";

type View = "graph" | "yaml";
/** DAG mode: View (default) is the read-only graph with live run state, Edit the editor. */
type Mode = "view" | "edit";

// CodeMirror is only downloaded when the YAML view is first opened.
const YamlPane = lazy(() => import("./YamlPane").then((m) => ({ default: m.YamlPane })));

/** DAG routes (graph and `publish`): load the `ci` tree once per visit and share one store between both screens. */
export function Editor() {
  const { owner, repo, base } = useRepoParams();
  const repoQ = useRepo();
  // A snapshot per visit: no refetch while open (it would reload the store), no cache across visits (stale baseHead).
  const tree = useQuery({ queryKey: ["ci-tree", owner, repo], queryFn: () => api<CiTree>(`${base}/ci-tree`), staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const canWrite = !!repoQ.data?.permissions?.push;
  // returning the refetch keeps the button pending until the editor can open
  const create = useMutation({ mutationFn: () => api(`${base}/ci-branch`, { method: "POST" }), retry: false, onSuccess: () => tree.refetch() });

  // a failed background refetch keeps the cached repo: only block when there is no repo data at all
  if (tree.isError || (repoQ.isError && !repoQ.data)) return <Page><Alert><ErrorText error={tree.error ?? repoQ.error} /></Alert></Page>;
  if (tree.isPending || repoQ.isPending) return <Page><Empty>Loading workflows…</Empty></Page>;
  if (tree.data.baseHead === null)
    return (
      <Page>
        <Alert kind="info">
          This repository has no <span className="mono">{CI}</span> branch. The editor works on reusable workflows kept in an orphan <span className="mono">{CI}</span> branch
          under <span className="mono">.github/workflows/</span>, called from thin entry points in <span className="mono">{tree.data.defaultBranch}</span> as{" "}
          <span className="mono">{`${owner}/${repo}/.github/workflows/<file>@${CI}`}</span>. Create the <span className="mono">{CI}</span> branch to start editing.
        </Alert>
        {create.isError && <Alert><ErrorText error={create.error} /></Alert>}
        <div className="flex items-center gap-3 mt-3">
          <Button variant="primary" disabled={!canWrite || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? "Creating…" : <>Create <span className="mono">{CI}</span> branch</>}
          </Button>
          {!canWrite && <span className="text-xs text-fg-muted">Write access required.</span>}
        </div>
      </Page>
    );
  return (
    <ReactFlowProvider>
      <Workspace key={`${owner}/${repo}/${canWrite}`} tree={tree.data} owner={owner} repo={repo} base={base} canWrite={canWrite} />
    </ReactFlowProvider>
  );
}

function Workspace({ tree: initial, owner, repo, base, canWrite }: { tree: CiTree; owner: string; repo: string; base: string; canWrite: boolean }) {
  const [store] = useState(() => {
    const s = createEditorStore({ owner, repo, canWrite });
    s.load(initial, { restore: true });
    return s;
  });
  // the store's tree, not the prop: publish and rebase replace it
  const tree = useEditor(store, (s) => s.tree!);
  const publishing = !!useMatch("/:owner/:repo/editor/publish");
  const navigate = useNavigate();
  const { fitView } = useReactFlow();
  const [mode, setMode] = useState<Mode>("view");
  const edit = mode === "edit";
  const [tab, setView] = useState<View>("graph");
  const view = edit ? tab : "graph";
  const [branch] = useBranchParam();
  const [runsOf, setRunsOf] = useState<string[] | null>(null);
  const canEdit = canWrite && edit;
  // cached by texts, positions and pin state: re-renders on edits, and on moves/Pin layout while pinned
  const changed = useEditor(store, () => store.changedFiles());
  const changedKeys = useMemo(() => new Set(changed.map((f) => fileKey(f))), [changed]);
  const deleted = useEditor(store, (s) => s.deleted);
  const original = useEditor(store, (s) => s.original);
  const writable = useMemo(() => writableBranches(tree), [tree]);
  const [newWf, setNewWf] = useState<string | null>(null);
  const empty = tree.files.every((f) => deleted.has(fileKey(f)));
  const ext = useEditor(store, (s) => s.external.length > 0);
  const ctx = useMemo(() => ({ owner, repo, ciPaths: ciPathsOf(tree.files) }), [owner, repo, tree]);

  if (publishing) return <Publish store={store} owner={owner} repo={repo} base={base} canWrite={canWrite} />;
  return (
    <main className="flex-1 flex flex-col min-h-0">
      {!canWrite && (
        <div className="px-4 pt-3">
          <Alert kind="warn">Write access required: you can view the graph, but editing needs push permission on {owner}/{repo}.</Alert>
        </div>
      )}
      {!!tree.skipped.length && (
        <div className="px-4 pt-3">
          <Alert kind="warn">
            Could not load {plural(tree.skipped.length, "file")} (binary, truncated or over 1 MB):{" "}
            {tree.skipped.map((s, i) => <span key={s}>{i ? ", " : ""}<span className="mono">{s}</span></span>)}
          </Alert>
        </div>
      )}
      <TopBar store={store} files={tree.files} canWrite={canWrite} baseHead={tree.baseHead!} changed={changed} onPublish={() => navigate("publish")} view={view} onView={setView} mode={mode} onMode={setMode} owner={owner} repo={repo} onNewWorkflow={() => setNewWf(CI)} external={ext && view === "graph"} />
      {newWf && <NewWorkflow store={store} owner={owner} repo={repo} branch={newWf} onClose={() => setNewWf(null)} />}
      <div className="flex-1 min-h-[480px] grid grid-cols-1 md:grid-cols-[220px_1fr] xl:grid-cols-[220px_1fr_280px]">
        <aside className="hidden md:block border-r border-border-soft bg-bg-inset overflow-y-auto">
          <FileList
            files={tree.files}
            changed={changedKeys}
            deleted={deleted}
            isNew={(fk) => original[fk] === ""}
            branches={[...writable]}
            writable={writable}
            defaultBranch={tree.defaultBranch}
            canWrite={canEdit}
            onAdd={setNewWf}
            onRestore={(fk) => store.restoreFile(fk)}
            onGo={(fk) => {
              store.closeExternal(0);
              store.select({ fileKey: fk });
              if (view === "graph") void fitView({ nodes: [{ id: fk }], padding: 0.2 });
            }}
          />
        </aside>
        <div className="relative">
          <div role={edit ? "tabpanel" : undefined} id="editor-view" aria-labelledby={edit ? `editor-tab-${view}` : undefined} className="absolute inset-0">
            {view === "graph" ? (
              <div className="h-full flex flex-col">
                <GraphBar store={store} owner={owner} repo={repo} />
                <div className="relative flex-1 min-h-0">
                  {/* hidden, not unmounted, under an opened external target: the repo graph keeps its viewport and selection */}
                  <div className={cn("absolute inset-0", ext && "invisible")}>
                    {empty ? (
                      <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-fg-muted">
                        <span>No workflows yet. Start with a reusable workflow in <span className="mono">{CI}</span>, then an entry point in <span className="mono">{tree.defaultBranch}</span> that calls it.</span>
                        {canEdit && (
                          <div className="flex gap-2">
                            <Button size="sm" onClick={() => setNewWf(CI)}>+ Workflow in {CI}</Button>
                            {writable.has(tree.defaultBranch) && <Button size="sm" onClick={() => setNewWf(tree.defaultBranch)}>+ Entry point in {tree.defaultBranch}</Button>}
                          </div>
                        )}
                      </div>
                    ) : (
                      <Canvas store={store} tree={tree} owner={owner} repo={repo} canWrite={canEdit} view={edit ? undefined : { branch, onOpen: setRunsOf }} />
                    )}
                  </div>
                  {ext && <div className="absolute inset-0"><ExternalCanvas store={store} ctx={ctx} branch={edit ? undefined : branch} /></div>}
                </div>
              </div>
            ) : (
              <Suspense fallback={<Empty>Loading YAML…</Empty>}><YamlPane store={store} canWrite={canWrite} /></Suspense>
            )}
          </div>
          <ErrorBanner store={store} />
        </div>
        <aside aria-label={edit || (ext && view === "graph") ? "Properties" : "Runs"} className="hidden xl:block border-l border-border-soft bg-bg-inset overflow-y-auto">
          {ext && view === "graph" ? (
            <ExternalProps store={store} ctx={ctx} />
          ) : edit ? (
            <Properties store={store} canWrite={canWrite} owner={owner} repo={repo} repoCtx={ctx} onDelete={(id) => confirmDeleteJobs(store, [id])} />
          ) : (
            <RunsPanel owner={owner} repo={repo} workflows={runsOf} branch={branch} />
          )}
        </aside>
      </div>
    </main>
  );
}

/** `external`: an external graph covers the repo graph, so no toolbar edits (spec §6.3 item 11). */
function TopBar({ store, files, canWrite, baseHead, changed, onPublish, view, onView, mode, onMode, owner, repo, onNewWorkflow, external }: { store: EditorStore; files: CiFile[]; canWrite: boolean; baseHead: string; changed: ChangedFile[]; onPublish: () => void; view: View; onView: (v: View) => void; mode: Mode; onMode: (m: Mode) => void; owner: string; repo: string; onNewWorkflow: () => void; external: boolean }) {
  const hunks = useMemo(() => changed.reduce((n, f) => n + structuredPatch(f.path, f.path, f.before, f.after ?? "", "", "", { context: 0 }).hunks.length, 0), [changed]);
  const tab = (v: View) => ({
    role: "tab",
    id: `editor-tab-${v}`,
    "aria-selected": view === v,
    "aria-controls": "editor-view",
    tabIndex: view === v ? 0 : -1,
    onClick: () => onView(v),
    // two tabs: either arrow moves to the other one, and selection follows focus
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const other = (e.currentTarget.nextElementSibling ?? e.currentTarget.previousElementSibling) as HTMLElement;
      other.focus();
      other.click();
    },
    className: cn("px-2.5 py-1 rounded text-[12px]", view === v ? "bg-muted text-fg" : "text-fg-muted hover:text-fg"),
  });
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-border-soft">
      <span className="text-[12px] text-fg-muted">Branch</span>
      <span className="mono text-[12px] border border-border rounded-md px-2 py-0.5" title={baseHead}>{CI} @ {baseHead.slice(0, 7)}</span>
      {mode === "edit" && (
        <>
          <div role="tablist" aria-label="View" className="flex gap-0.5 border border-border rounded-md p-0.5">
            <button {...tab("graph")}>Graph</button>
            <button {...tab("yaml")}>YAML</button>
          </div>
          {canWrite && !external && <Toolbar store={store} files={files} owner={owner} repo={repo} onNewWorkflow={onNewWorkflow} />}
        </>
      )}
      <div className="flex-1" />
      <div role="group" aria-label="Mode" className="flex gap-0.5 border border-border rounded-md p-0.5">
        {(["edit", "view"] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => onMode(m)} className={cn("px-2.5 py-1 rounded text-[12px]", mode === m ? "bg-muted text-fg" : "text-fg-muted hover:text-fg")}>
            {m === "edit" ? "Edit" : "View"}
          </button>
        ))}
      </div>
      <span className="text-[12px] text-fg-muted">{changed.length ? `${plural(hunks, "change")} in ${plural(changed.length, "file")}` : "No changes"}</span>
      <Button variant="primary" size="sm" disabled={!changed.length} onClick={onPublish}>Publish…</Button>
    </div>
  );
}
