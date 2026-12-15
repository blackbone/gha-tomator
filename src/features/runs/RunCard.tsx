import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { ChevronRight, ChevronDown } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { ErrorText } from "@/components/ErrorText";
import { ofAttempt, runKeys, type Job, type RunDetail } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Empty, Section } from "@/components/ui";
import { StatusPill, StatusText } from "@/components/status";
import { Freshness } from "@/components/Freshness";
import { useRepoParams } from "@/features/repo";
import { useFavicon, favOf } from "@/lib/favicon";
import { every, useNow } from "@/lib/poll";
import { ago, bytes, dur, short } from "@/lib/utils";
import { ciSha } from "./RunsTable";

const POLL = 7, HIDDEN = 30;
type Result = { result: Record<string, unknown> | null; error?: string };
/** Network errors, 5xx and 429 pass (e.g. after going back online, or after the rate-limit pause); another 4xx answer stays. */
const transient = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 429;
const retryTransient = (n: number, e: Error) => transient(e) && n < 2;
/** A 429 waits for its Retry-After (60 s without one); the rest backs off from 1 s. */
const retryDelay = (n: number, e: Error) => (e instanceof ApiError && e.status === 429 ? (e.retryAfter ?? 60) * 1000 : Math.min(1000 * 2 ** n, 10_000));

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
  const qc = useQueryClient();
  const key = runKeys.detail(owner, repo, id);
  const q = useQuery({
    queryKey: key,
    // patch: on a mixed 200/304 the Worker leaves out the parts that did not change and the client keeps its copy of them.
    queryFn: () => api<RunDetail>(`${base}/runs/${id}`, { patch: true }),
    // Right after dispatch the run may 404 for a few seconds: retry with backoff. A run already shown that 404s is gone.
    retry: (n, e) => e instanceof ApiError && e.status === 404 && n < 8 && !qc.getQueryData(key),
    retryDelay,
    // Stop on completion, and on a lasting error (404/403…) that polling would only repeat; slower in a hidden tab.
    refetchInterval: (query) => (query.state.data?.run.status === "completed" || (query.state.error && !transient(query.state.error)) ? false : every((document.hidden ? HIDDEN : POLL) * 1000)()),
    // The only query that refreshes in a background tab: it drives the favicon (tech plan §7).
    refetchIntervalInBackground: true,
  });
  const run = q.data?.run;
  const gone = q.isError && !transient(q.error);
  useFavicon(run && !gone ? favOf(run.status, run.conclusion) : "default");
  const done = run?.status === "completed";
  // The artifact list covers every attempt of the run: show and read only the current attempt's.
  const artifacts = q.data ? q.data.artifacts.filter((a) => ofAttempt(a, q.data.run.run_started_at)) : [];
  // shortcut: the Worker lists 100 artifacts; past that the result may be unlisted, so ask the Worker anyway.
  const hasResult = artifacts.some((a) => a.name === "result" && !a.expired) || (q.data?.artifacts.length ?? 0) >= 100;
  // One result per attempt: a re-run keeps `id` and bumps `run_attempt`, so the previous attempt's result never shows.
  const result = useQuery({
    queryKey: runKeys.result(owner, repo, id, run?.run_attempt ?? 0),
    queryFn: () => api<Result>(`${base}/runs/${id}/result?since=${encodeURIComponent(run!.run_started_at)}`),
    enabled: done && hasResult,
    staleTime: Infinity,
    retry: retryTransient,
    retryDelay,
  });

  if (q.isPending) return <Page wide><div className="text-fg-muted">{q.failureCount ? "Creating run… waiting for GitHub to list it" : "Loading…"}</div></Page>;
  // A transient refresh failure keeps the card on the last data (Freshness marks it stale); a lasting one (404/403…) replaces it.
  if (!q.data || !run || gone) return <Page wide><Alert><ErrorText error={q.error} /></Alert></Page>;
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
            : !hasResult ? <span className="text-fg-subtle">no result artifact</span>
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
          {!artifacts.length ? (
            <Empty>{done ? "No artifacts." : "None yet. They appear when the run uploads them."}</Empty>
          ) : (
            <table className="dense">
              <tbody>
                {artifacts.map((a) => (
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
