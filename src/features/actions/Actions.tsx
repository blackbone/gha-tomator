import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Play } from "lucide-react";
import { ErrorText } from "@/components/ErrorText";
import { Page } from "@/components/Layout";
import { Alert, Button, Empty, Input, Section, Select } from "@/components/ui";
import { Freshness } from "@/components/Freshness";
import { useBranches, useRepo, useRepoParams } from "@/features/repo";
import { RunsTable } from "@/features/runs/RunsTable";
import { DispatchForm } from "@/features/dispatch/DispatchForm";
import { useNow } from "@/lib/poll";
import { cn } from "@/lib/utils";
import { useWebMcpTools } from "@/lib/webmcp";
import { actionsTools, activeWorkflows, EVENTS, POLL, runsParams, runsQuery, STATUSES, workflowsQuery, type RunFilters } from "./tools";

/** One Actions screen: workflows on the left; runs with filters and the dispatch form on the right. */
export function Actions() {
  const { owner, repo, base } = useRepoParams();
  const repoQ = useRepo();
  const branches = useBranches();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const now = useNow(5000);
  // Functional update: two changes before the next render (e.g. from agent tools) both land.
  const set = (patch: Record<string, string | null>) =>
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
      return n;
    });
  const filters: RunFilters = { workflow: sp.get("workflow") ?? "", branch: sp.get("branch") ?? "", event: sp.get("event") ?? "", status: sp.get("status") ?? "", sha: sp.get("sha") ?? "" };
  const { branch, sha, event, status } = filters;
  const [shaInput, setShaInput] = useState(sha);
  const showForm = sp.get("run") === "1";
  const filtered = !!(branch || sha || event || status);
  const clearFilters = () => { setShaInput(""); set({ branch: null, sha: null, event: null, status: null }); };

  const wfs = useQuery(workflowsQuery(owner, repo, base));
  const list = activeWorkflows(wfs.data);
  const sel = list.find((w) => String(w.id) === filters.workflow);
  const runs = useQuery(runsQuery(owner, repo, base, runsParams(filters, list).toString()));
  const canWrite = !!repoQ.data?.permissions?.push;
  const defaultBranch = repoQ.data?.default_branch ?? wfs.data?.default_branch ?? "main";
  // Only a successful load can be empty: pending and failed queries never reach the empty state (spec §6.1 p.7).
  const empty = runs.isSuccess && !runs.data.runs.length;

  useWebMcpTools(
    actionsTools({
      qc, owner, repo, base, filters,
      branches: branches.data?.map((b) => b.name),
      runs: runs.data?.runs,
      apply: (f) => {
        setShaInput(f.sha);
        set({ workflow: f.workflow || null, branch: f.branch || null, event: f.event || null, status: f.status || null, sha: f.sha || null, ...(f.workflow !== filters.workflow && { run: null }) });
      },
      open: (id) => nav(`/${owner}/${repo}/runs/${id}`),
    }),
  );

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
            <form
              toolname="filter_runs_by_commit"
              tooldescription="Fills the commit SHA filter of the run list on the Actions screen. The user presses Enter to apply it."
              onSubmit={(e) => { e.preventDefault(); set({ sha: shaInput.trim() || null }); }}
            >
              <Input
                name="sha" aria-label="Commit SHA" className="mono w-56" placeholder="Filter by commit SHA" value={shaInput} onChange={(e) => setShaInput(e.target.value)}
                toolparamdescription="Head commit SHA of the runs to show (hex); empty clears the filter."
              />
            </form>
            {filtered && !empty && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear filters</Button>}
            <div className="flex-1" />
            <Freshness q={runs} intervalS={POLL} />
          </div>

          <Section title="Runs">
            {runs.isError && <div className="p-3"><Alert><ErrorText error={runs.error} /></Alert></div>}
            {empty && <NoRuns filtered={filtered} onClear={clearFilters} />}
            {!!runs.data?.runs.length && <RunsTable runs={runs.data.runs} now={now} branch />}
          </Section>

        </div>
      </div>
    </Page>
  );
}

/**
 * Empty run list (spec §6.1 p.7): a sleeping Tomator over "No runs yet." or, with filters, "No runs match." plus the
 * screen's only "Clear filters" action (the toolbar copy hides meanwhile). The illustration is decorative.
 */
function NoRuns({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  return (
    <div className="px-4 py-8 flex flex-col items-center gap-3 text-center text-[13px] text-fg-muted">
      <img src="/tomator/tomator-sleep.webp" alt="" width={96} height={96} decoding="async" className="w-24 h-24" />
      <p className="m-0">{filtered ? "No runs match." : "No runs yet."}</p>
      {filtered && <Button size="sm" onClick={onClear}>Clear filters</Button>}
    </div>
  );
}
