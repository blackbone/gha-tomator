import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { ChevronRight, ChevronDown } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { ErrorText } from "@/components/ErrorText";
import { runKeys, type Job, type RunDetail } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Empty, Section } from "@/components/ui";
import { StatusPill, StatusText } from "@/components/status";
import { Freshness } from "@/components/Freshness";
import { useRepoParams } from "@/features/repo";
import { every, useNow } from "@/lib/poll";
import { ago, bytes, dur, short } from "@/lib/utils";
import { ciSha } from "./RunsTable";

const POLL = 7;
type Result = { result: Record<string, unknown> | null; error?: string };
/** Network errors and 5xx are transient (e.g. right after going back online); a 4xx answer stays as it is. */
const retryTransient = (n: number, e: Error) => !(e instanceof ApiError && e.status < 500) && n < 2;

function JobRow({ job, now, open, toggle }: { job: Job; now: number; open: boolean; toggle: () => void }) {
  return (
    <div className="border-b border-border-soft last:border-b-0">
      <div className="px-4 py-2.5 flex gap-3 items-center">
        <button onClick={toggle} className="text-fg-muted cursor-pointer" aria-label={open ? "Collapse steps" : "Expand steps"}>
          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
        <StatusText status={job.status} conclusion={job.conclusion} label={false} />
        <span className="font-medium">{job.name}</span>
        {job.workflow_sha && <span className="mono text-xs text-fg-subtle" title="job.workflow_sha">ci {short(job.workflow_sha, 7)}</span>}
        <div className="flex-1" />
        <span className="mono text-fg-muted">{dur(job.started_at, job.completed_at, now)}</span>
        <a href={job.html_url} target="_blank" rel="noreferrer">logs ↗</a>
      </div>
      {open && (
        <div className="flex flex-col gap-1.5 pl-14 pr-4 pb-3 text-[13px]">
          {job.steps.map((s) => (
            <div key={s.number} className={`flex gap-2.5 ${s.status === "queued" || s.status === "pending" ? "text-fg-subtle" : ""}`}>
              <StatusText status={s.status} conclusion={s.conclusion} label={false} />
              <span>{s.name}</span>
              <div className="flex-1" />
              <span className="mono text-fg-muted">{s.started_at ? dur(s.started_at, s.completed_at, now) : ""}</span>
            </div>
          ))}
          {!job.steps.length && <span className="text-fg-subtle">No steps yet.</span>}
        </div>
      )}
    </div>
  );
}

export function RunCard() {
  const { owner, repo, base } = useRepoParams();
  const { id } = useParams() as { id: string };
  const now = useNow();
  const [openJobs, setOpen] = useState<Record<number, boolean>>({});
  const q = useQuery({
    queryKey: runKeys.detail(owner, repo, id),
    // patch: on a mixed 200/304 the Worker leaves out the parts that did not change and the client keeps its copy of them.
    queryFn: () => api<RunDetail>(`${base}/runs/${id}`, { patch: true }),
    // Right after dispatch the run may 404 for a few seconds: retry with backoff.
    retry: (n, e) => e instanceof ApiError && e.status === 404 && n < 8,
    retryDelay: (n) => Math.min(1000 * 2 ** n, 10_000),
    refetchInterval: (query) => (query.state.data?.run.status === "completed" ? false : every(POLL * 1000)()),
  });
  const run = q.data?.run;
  const done = run?.status === "completed";
  // One result per attempt: a re-run keeps `id` and bumps `run_attempt`, so the previous attempt's result never shows.
  const result = useQuery({
    queryKey: runKeys.result(owner, repo, id, run?.run_attempt ?? 0),
    queryFn: () => api<Result>(`${base}/runs/${id}/result`),
    enabled: done,
    staleTime: Infinity,
    retry: retryTransient,
  });

  if (q.isPending) return <Page wide><div className="text-fg-muted">{q.failureCount ? "Creating run… waiting for GitHub to list it" : "Loading…"}</div></Page>;
  // A failed refresh keeps the card on the last data (Freshness marks it stale); only a card without data shows the error.
  if (!q.data || !run) return <Page wide><Alert><ErrorText error={q.error} /></Alert></Page>;
  const ci = ciSha(run);

  return (
    <Page wide>
      <div className="flex flex-wrap items-center gap-3">
        <Link to={`/${owner}/${repo}/actions?workflow=${run.workflow_id}`} className="text-[13px]">← Actions</Link>
        <h1 className="m-0 text-xl font-semibold">{run.display_title || run.name} <span className="text-fg-muted font-normal">#{run.run_number}{run.run_attempt > 1 && ` (attempt ${run.run_attempt})`}</span></h1>
        <StatusPill status={run.status} conclusion={run.conclusion} extra={dur(run.run_started_at, done ? run.updated_at : null, now)} />
        <div className="flex-1" />
        <Freshness q={q} intervalS={done ? undefined : POLL} />
        <a href={run.html_url} target="_blank" rel="noreferrer" className="border border-border rounded-md px-3 py-1.5 text-[13px] text-fg hover:no-underline hover:bg-panel">Open in GitHub ↗</a>
      </div>

      <section className="grid gap-3 grid-cols-1 md:grid-cols-3">
        <div className="border border-border rounded-lg px-4 py-3.5 flex flex-col gap-1.5">
          <span className="text-xs text-fg-muted">Product source</span>
          <span>{run.head_branch} · <span className="mono">{short(run.head_sha, 10)}</span></span>
          <span className="text-xs text-fg-subtle">run.head_sha</span>
        </div>
        <div className="border border-border rounded-lg px-4 py-3.5 flex flex-col gap-1.5">
          <span className="text-xs text-fg-muted">CI version</span>
          <span>{ci ? <>ci · <span className="mono">{short(ci, 10)}</span></> : <span className="text-fg-subtle">no reusable workflow</span>}</span>
          <span className="text-xs text-fg-subtle">referenced_workflows{run.referenced_workflows.length > 1 && ` (${run.referenced_workflows.length})`}</span>
        </div>
        <div className="border border-border rounded-lg px-4 py-3.5 flex flex-col gap-1.5 min-w-0">
          <span className="text-xs text-fg-muted">Build result</span>
          {!done ? <span className="text-fg-subtle">after completion</span>
            : result.isPending ? <span className="text-fg-subtle">loading…</span>
            : result.data?.result ? <span className="mono text-[13px] truncate" title={JSON.stringify(result.data.result)}>{"version" in result.data.result ? String(result.data.result.version) : JSON.stringify(result.data.result)}</span>
            : <span className="text-fg-subtle">{result.data?.error ?? (result.isError ? <ErrorText error={result.error} /> : "no result artifact")}</span>}
          <span className="text-xs text-fg-subtle">result.json artifact</span>
        </div>
      </section>

      <section className="border border-border rounded-lg px-4 py-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
        <span className="text-fg-muted">Run name:</span>
        <span className="mono">{run.display_title}</span>
        <div className="flex-1" />
        <span className="text-fg-muted">{run.event} · by {run.triggering_actor ?? run.actor} · {ago(run.created_at, now)} · workflow_run_id <span className="mono">{run.id}</span></span>
      </section>

      <div className="flex flex-wrap gap-5 items-start">
        <Section title="Jobs" className="flex-[999_1_560px]">
          {!q.data.jobs.length && <Empty>No jobs yet.</Empty>}
          {q.data.jobs.map((j) => (
            <JobRow key={j.id} job={j} now={now} open={openJobs[j.id] ?? j.status !== "completed"} toggle={() => setOpen((o) => ({ ...o, [j.id]: !(o[j.id] ?? j.status !== "completed") }))} />
          ))}
        </Section>
        <Section title="Artifacts" className="flex-[1_1_300px]">
          {!q.data.artifacts.length ? (
            <Empty>{done ? "No artifacts." : "None yet. They appear when the run uploads them."}</Empty>
          ) : (
            <table className="dense">
              <tbody>
                {q.data.artifacts.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">{a.expired ? <span className="text-fg-subtle line-through">{a.name}</span> : <a href={`${run.html_url}/artifacts/${a.id}`} target="_blank" rel="noreferrer">{a.name}</a>}</td>
                    <td className="text-fg-muted">{bytes(a.size_in_bytes)}</td>
                    <td className="text-fg-subtle text-xs">{a.expired ? "expired" : `exp. ${new Date(a.expires_at).toLocaleDateString()}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      </div>
    </Page>
  );
}
