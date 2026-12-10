import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Play } from "lucide-react";
import { api } from "@/api/client";
import { ErrorText } from "@/components/ErrorText";
import type { Run, Workflow } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Button, Empty, Input, Section, Select } from "@/components/ui";
import { Freshness } from "@/components/Freshness";
import { useBranches, useRepo, useRepoParams } from "@/features/repo";
import { RunsTable } from "@/features/runs/RunsTable";
import { DispatchForm } from "@/features/dispatch/DispatchForm";
import { every, useNow } from "@/lib/poll";
import { cn } from "@/lib/utils";

const POLL = 20;
const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release"];
const STATUSES = ["queued", "in_progress", "completed", "success", "failure", "cancelled", "skipped"];

/** One Actions screen: workflows on the left; runs with filters and the dispatch form on the right. */
export function Actions() {
  const { owner, repo, base } = useRepoParams();
  const repoQ = useRepo();
  const branches = useBranches();
  const [sp, setSp] = useSearchParams();
  const now = useNow(5000);
  const set = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
    setSp(n);
  };
  const wfId = sp.get("workflow");
  const branch = sp.get("branch") ?? "";
  const sha = sp.get("sha") ?? "";
  const event = sp.get("event") ?? "";
  const status = sp.get("status") ?? "";
  const [shaInput, setShaInput] = useState(sha);
  const showForm = sp.get("run") === "1";

  const wfs = useQuery({ queryKey: ["workflows", owner, repo], queryFn: () => api<{ default_branch: string; workflows: Workflow[] }>(`${base}/workflows`), staleTime: 60_000 });
  const list = (wfs.data?.workflows ?? []).filter((w) => w.state === "active").sort((a, b) => a.name.localeCompare(b.name));
  const sel = list.find((w) => String(w.id) === wfId);
  const qs = new URLSearchParams({ per_page: "30", ...(sel && { workflow: String(sel.id) }), ...(branch && { branch }), ...(sha && { head_sha: sha }), ...(event && { event }), ...(status && { status }) });
  const runs = useQuery({ queryKey: ["runs", owner, repo, qs.toString()], queryFn: () => api<{ runs: Run[] }>(`${base}/runs?${qs}`), refetchInterval: every(POLL * 1000) });
  const canWrite = !!repoQ.data?.permissions?.push;
  const defaultBranch = repoQ.data?.default_branch ?? wfs.data?.default_branch ?? "main";

  const item = (active: boolean) => cn("w-full text-left px-4 py-2 border-b border-border-soft last:border-b-0 flex items-center gap-2 cursor-pointer hover:bg-panel", active && "bg-muted");
  return (
    <Page wide>
      {wfs.isError && <Alert><ErrorText error={wfs.error} /></Alert>}
      <div className="flex flex-wrap gap-5 items-start">
        <Section title="Workflows" className="flex-[1_1_240px] max-w-full md:max-w-[300px]">
          <button onClick={() => set({ workflow: null, run: null })} className={item(!sel)}><span className="font-medium">All workflows</span></button>
          {wfs.isPending && <Empty>Loading…</Empty>}
          {list.map((w) => (
            <button key={w.id} onClick={() => set({ workflow: String(w.id), run: null })} className={item(w.id === sel?.id)} title={w.path}>
              <span className="flex flex-col min-w-0 flex-1">
                <span className="font-medium truncate">{w.name}</span>
                <span className="mono text-xs text-fg-muted truncate">{w.path.replace(".github/workflows/", "")}</span>
              </span>
              {w.dispatchable && <Play className="w-3.5 h-3.5 text-fg-muted shrink-0" aria-label="manual run" />}
            </button>
          ))}
        </Section>

        <div className="flex-[999_1_520px] min-w-0 flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="m-0 text-xl font-semibold">{sel?.name ?? "All workflows"}</h1>
            {sel && <a href={sel.html_url} target="_blank" rel="noreferrer" className="mono text-xs">{sel.path} ↗</a>}
            <div className="flex-1" />
            {sel?.dispatchable && (
              <Button variant={showForm ? "default" : "primary"} onClick={() => set({ run: showForm ? null : "1" })}>
                <Play className="w-3.5 h-3.5" /> Run workflow
              </Button>
            )}
          </div>

          {sel?.dispatchable && showForm && (
            <Section title={<>Run <span className="mono font-normal">{sel.name}</span></>}>
              <DispatchForm key={sel.id} wf={sel} defaultBranch={defaultBranch} canWrite={canWrite} />
            </Section>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <Select aria-label="Branch" className="min-w-44" value={branch} onChange={(e) => set({ branch: e.target.value || null })}>
              <option value="">All branches</option>
              {(branches.data ?? []).map((b) => <option key={b.name}>{b.name}</option>)}
            </Select>
            <Select aria-label="Event" value={event} onChange={(e) => set({ event: e.target.value || null })}>
              <option value="">All events</option>
              {EVENTS.map((v) => <option key={v}>{v}</option>)}
            </Select>
            <Select aria-label="Status" value={status} onChange={(e) => set({ status: e.target.value || null })}>
              <option value="">All statuses</option>
              {STATUSES.map((v) => <option key={v}>{v}</option>)}
            </Select>
            <form onSubmit={(e) => { e.preventDefault(); set({ sha: shaInput.trim() || null }); }}>
              <Input aria-label="Commit SHA" className="mono w-56" placeholder="Filter by commit SHA" value={shaInput} onChange={(e) => setShaInput(e.target.value)} />
            </form>
            {(branch || sha || event || status) && <Button variant="ghost" size="sm" onClick={() => { setShaInput(""); set({ branch: null, sha: null, event: null, status: null }); }}>Clear filters</Button>}
            <div className="flex-1" />
            <Freshness q={runs} intervalS={POLL} />
          </div>

          <Section title="Runs">
            {runs.isError && <div className="p-3"><Alert><ErrorText error={runs.error} /></Alert></div>}
            {runs.isSuccess && !runs.data.runs.length && <Empty>No runs match.</Empty>}
            {!!runs.data?.runs.length && <RunsTable runs={runs.data.runs} now={now} branch />}
          </Section>

        </div>
      </div>
    </Page>
  );
}
