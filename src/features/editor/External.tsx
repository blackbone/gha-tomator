import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, type Node } from "@xyflow/react";
import { api } from "@/api/client";
import type { UsesSource } from "@/api/types";
import { ErrorText } from "@/components/ErrorText";
import { Button, Empty, Input } from "@/components/ui";
import { useMe } from "@/features/auth/auth";
import { useInstallations } from "@/features/auth/Install";
import { splitAction } from "@shared/uses";
import type { JobInfo } from "@shared/yaml/workflow";
import { externalLive, useLastRuns } from "./live";
import { buildExternal, callIO, EXT, externalUses, fileLayout, nestedScope, parseAction, splitNode, type JobNodeData, type Level, type Scope, type StepNodeData } from "./model";
import { nodeTypes } from "./nodes";
import { useEditor, type EditorStore } from "./store";
import { caption, show } from "./widgets";

/** This repo and its own `ci` workflow paths: what is not external (spec §6.3 item 11). */
export type RepoCtx = { owner: string; repo: string; ciPaths: Set<string> };

/** Source of an external `uses`, cached per `uses` string for the tab session. */
const useUsesSource = (uses: string) =>
  useQuery({ queryKey: ["uses-source", uses], queryFn: () => api<UsesSource>(`/api/uses?uses=${encodeURIComponent(uses)}`), staleTime: Infinity, gcTime: Infinity, retry: false });

/** Lowercased logins whose targets may show live state: the user and the accounts of their installations. */
function useOwners(enabled: boolean) {
  const me = useMe().data?.login;
  const inst = useInstallations({ enabled }).data?.installations;
  return useMemo(() => new Set([me, ...(inst ?? []).map((i) => i.account.login)].flatMap((l) => (l ? [l.toLowerCase()] : []))), [me, inst]);
}

/** "Open as graph" next to an external `uses`; nothing for local, docker, ref-less or own `ci` uses. `scope` runs on click. */
export function OpenAsGraph({ store, uses, scope, ctx }: { store: EditorStore; uses: unknown; scope?: () => Scope | undefined; ctx: RepoCtx }) {
  if (!externalUses(uses, ctx.owner, ctx.repo, ctx.ciPaths)) return null;
  return <Button size="sm" className="self-start" onClick={() => store.openExternal({ uses: String(uses), scope: scope?.() })}>Open as graph</Button>;
}

/** Top of the graph window: breadcrumbs (`<this repo>` › opened targets) and the open-by-ref field. */
export function GraphBar({ store, owner, repo }: { store: EditorStore; owner: string; repo: string }) {
  const levels = useEditor(store, (s) => s.external);
  const [ref, setRef] = useState("");
  const [err, setErr] = useState("");
  const crumbs = [`${owner}/${repo}`, ...levels.map((l) => l.uses)];
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-border-soft bg-bg-inset text-[12px]">
      <nav aria-label="Graph breadcrumbs" className="flex-1 min-w-0 overflow-x-auto">
        <ol className="flex items-center gap-1">
          {crumbs.map((c, i) => (
            <li key={i} className="flex items-center gap-1 shrink-0">
              {i > 0 && <span aria-hidden className="text-fg-subtle">›</span>}
              {i === crumbs.length - 1 ? (
                <span aria-current="location" className="mono">{c}</span>
              ) : (
                <button type="button" className="mono text-accent hover:underline cursor-pointer" onClick={() => store.closeExternal(i)}>{c}</button>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          const uses = ref.trim();
          if (!splitAction(uses)?.ref) return setErr("expected owner/repo[/path]@ref");
          store.openExternal({ uses });
          setRef("");
          setErr("");
        }}
      >
        <Input aria-label="Open owner/repo[/path]@ref" placeholder="owner/repo[/path]@ref" value={ref} onChange={(e) => setRef(e.target.value)} className="mono text-[12px] w-64" aria-invalid={!!err} aria-describedby={err ? "open-ref-error" : undefined} />
        <Button size="sm" type="submit">Open</Button>
      </form>
      {err && <span id="open-ref-error" role="alert" className="text-bad w-full text-right">{err}</span>}
    </div>
  );
}

/** Uses of a node of an external level and the scope its target runs under. */
function nestedOf(n: Node, level: Level): Level | null {
  if (n.type === "job") {
    const { job } = n.data as JobNodeData;
    return job.uses ? { uses: job.uses, scope: nestedScope(level.scope, job) } : null;
  }
  const { step } = n.data as StepNodeData;
  return step && typeof step.uses === "string" ? { uses: step.uses, scope: nestedScope(level.scope, null, step) } : null;
}

/**
 * The deepest opened external target, read-only, in place of the repo graph. `branch`: View mode's header branch selection
 * (live state); undefined in Edit. Esc goes one level up.
 */
export function ExternalCanvas({ store, ctx, branch }: { store: EditorStore; ctx: RepoCtx; branch?: string }) {
  const levels = useEditor(store, (s) => s.external);
  const extNode = useEditor(store, (s) => s.extNode);
  const level = levels[levels.length - 1]!;
  const src = useUsesSource(level.uses);
  const built = useMemo(() => (src.data ? buildExternal(src.data, level.uses) : null), [src.data, level.uses]);
  // live state only in View, for a caller in this repo's runs and a target owned by the user or their orgs
  const wants = branch !== undefined && !!level.scope;
  const owners = useOwners(wants);
  const scope = wants && owners.has(splitAction(level.uses)!.owner.toLowerCase()) ? level.scope : undefined;
  const names = useMemo(() => (scope ? [scope.workflow] : []), [scope]);
  const run = useLastRuns(ctx.owner, ctx.repo, names, branch ?? "").get(scope?.workflow ?? "");
  const nodes = useMemo(() => {
    if (!built) return [];
    const live = scope && run ? externalLive(built.nodes, scope, run) : undefined;
    return built.nodes.map((n) => (live?.has(n.id) || n.id === extNode ? { ...n, selected: n.id === extNode, data: { ...n.data, live: live?.get(n.id) } } : n));
  }, [built, scope, run, extNode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable], [role=dialog], [aria-modal]"))) return;
      store.closeExternal(store.getState().external.length - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  if (src.isError) return <div role="alert" className="p-6 text-[13px] text-bad">Can't open <span className="mono">{level.uses}</span>: <ErrorText error={src.error} /></div>;
  if (!built) return <Empty>Loading {level.uses}…</Empty>;
  return (
    // a provider per level: each opens with its own fitted viewport, the repo graph keeps its own
    <ReactFlowProvider key={levels.length}>
      <ReactFlow
        nodes={nodes}
        edges={built.edges}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        deleteKeyCode={null}
        onNodeClick={(_, n) => store.selectExternal(n.id)}
        onPaneClick={() => store.selectExternal(undefined)}
        onNodeDoubleClick={(_, n) => {
          const next = nestedOf(n, level);
          if (next && externalUses(next.uses, ctx.owner, ctx.repo, ctx.ciPaths)) store.openExternal(next);
        }}
        fitView
        minZoom={0.1}
      >
        <Background />
        <MiniMap pannable zoomable />
        <Controls showInteractive={false} />
      </ReactFlow>
    </ReactFlowProvider>
  );
}

const Fact = ({ label, value }: { label: string; value: unknown }) =>
  value === undefined || value === null || value === "" ? null : (
    <div className="flex flex-col gap-0.5">
      <span className={caption}>{label}</span>
      <span className="mono text-[12px] whitespace-pre-wrap break-all">{show(value)}</span>
    </div>
  );

/** `with`/`env` as `key: value` lines. */
const Map_ = ({ label, value }: { label: string; value: unknown }) => {
  const e = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
  return !e.length ? null : (
    <div className="flex flex-col gap-0.5">
      <span className={caption}>{label}</span>
      <ul aria-label={label} className="mono text-[12px] break-all">{e.map(([k, v]) => <li key={k}>{k}: {show(v)}</li>)}</ul>
    </div>
  );
};

/** One step: `name`/`id`, `if`, `uses` (with "Open as graph") + `with`, or `run`, and `env`. */
function StepFacts({ step, open }: { step: Record<string, unknown>; open: React.ReactNode }) {
  return (
    <>
      <Fact label="id" value={step.id} />
      <Fact label="if" value={step.if} />
      <Fact label="uses" value={step.uses} />
      {open}
      <Map_ label="with" value={step.with} />
      <Fact label="run" value={step.run} />
      <Map_ label="env" value={step.env} />
    </>
  );
}

/** Inputs (name, required, default) and outputs of the opened target. */
function Io({ inputs, outputs }: { inputs: { key: string; required: boolean; default?: string }[]; outputs: string[] }) {
  return (
    <>
      {inputs.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <span className={caption}>inputs</span>
          <ul aria-label="inputs" className="mono text-[12px] break-all">
            {inputs.map((i) => <li key={i.key}>{i.key}{i.required && " (required)"}{i.default !== undefined && ` = ${i.default}`}</li>)}
          </ul>
        </div>
      )}
      {outputs.length > 0 && <Fact label="outputs" value={outputs.join(", ")} />}
    </>
  );
}

/** Right panel while an external target is open: read-only properties of its selected node, or of the target itself. */
export function ExternalProps({ store, ctx }: { store: EditorStore; ctx: RepoCtx }) {
  const levels = useEditor(store, (s) => s.external);
  const extNode = useEditor(store, (s) => s.extNode);
  const level = levels[levels.length - 1]!;
  const src = useUsesSource(level.uses).data;
  if (!src) return <Empty>Select a job or step to see its properties.</Empty>;
  const key = extNode && extNode !== EXT ? splitNode(extNode).job : undefined;
  const open = (uses: unknown, job: JobInfo | null, step?: Record<string, unknown>) => (
    <OpenAsGraph store={store} uses={uses} scope={() => nestedScope(level.scope, job, step)} ctx={ctx} />
  );
  let title = level.uses, body: React.ReactNode;
  if (src.kind === "workflow") {
    const p = fileLayout(src.text);
    const job = p.jobs.find((j) => j.id === key);
    if (job) {
      title = job.id;
      body = (
        <>
          <Fact label="name" value={job.name} />
          <Fact label="uses" value={job.uses} />
          {open(job.uses, job)}
          <Fact label="runs-on" value={job.runsOn} />
          <Fact label="if" value={job.if} />
          <Fact label="needs" value={job.needs.join(", ")} />
          <Map_ label="with" value={job.with} />
          <Map_ label="env" value={job.envMap} />
          {(job.stepList ?? []).map((s, i) => (
            <section key={i} aria-label={`step ${i + 1}`} className="border border-border-soft rounded-md px-2 py-1.5 flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold">{i + 1}. {show(s.name) || show(s.uses) || "run"}</span>
              <StepFacts step={s} open={open(s.uses, job, s)} />
            </section>
          ))}
        </>
      );
    } else {
      body = <Io {...callIO(p.on)} />;
    }
  } else {
    const a = parseAction(src.text);
    const step = key !== undefined ? a.steps[Number(key)] : undefined;
    if (step) {
      title = show(step.name) || show(step.id) || `step ${Number(key) + 1}`;
      body = <StepFacts step={step} open={open(step.uses, null, step)} />;
    } else {
      title = a.name ?? level.uses;
      body = (
        <>
          <Fact label="description" value={a.description} />
          <Fact label="runs.using" value={a.using} />
          <Fact label="main" value={a.main} />
          <Fact label="image" value={a.image} />
          <Io inputs={a.inputs} outputs={a.outputs} />
        </>
      );
    }
  }
  return (
    <div className="flex flex-col">
      <div className="px-4 py-3 border-b border-border bg-panel flex items-center gap-2 min-w-0">
        <span className="font-semibold truncate">{title}</span>
        <span className="text-[11px] text-fg-muted shrink-0">read-only</span>
      </div>
      <div className="px-4 py-3.5 flex flex-col gap-3 text-[13px]">
        <span className="mono text-[11px] text-fg-muted break-all">{level.uses}</span>
        {body}
      </div>
    </div>
  );
}
