import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Link } from "react-router";
import { api, errorText } from "@/api/client";
import type { CheckRun, Commit, CommitStatus, Run } from "@/api/types";
import { Alert, Empty, Section } from "@/components/ui";
import { StatusText, statusOf } from "@/components/status";
import { Freshness } from "@/components/Freshness";
import { useRepoParams } from "@/features/repo";
import { every } from "@/lib/poll";
import { ago, dur, short } from "@/lib/utils";

const POLL = 30;

/** Commit summary + check runs and legacy statuses for one ref (SHA or branch). */
export function CommitChecks({ refName, now }: { refName: string; now: number }) {
  const { owner, repo, base } = useRepoParams();
  const isSha = /^[0-9a-f]{7,64}$/i.test(refName);
  const commit = useQuery({ queryKey: ["commit", owner, repo, refName], queryFn: () => api<Commit>(`${base}/commit/${encodeURIComponent(refName)}`), refetchInterval: isSha ? false : every(POLL * 1000) });
  const sha = commit.data?.sha;
  const checks = useQuery({ queryKey: ["checks", owner, repo, sha], queryFn: () => api<{ check_runs: CheckRun[]; statuses: CommitStatus[] }>(`${base}/checks/${sha}`), enabled: !!sha, refetchInterval: every(POLL * 1000) });
  const runs = useQuery({ queryKey: ["runs", owner, repo, "sha", sha], queryFn: () => api<{ runs: Run[] }>(`${base}/runs?head_sha=${sha}`), enabled: !!sha, refetchInterval: every(POLL * 1000) });

  const rows = useMemo(() => {
    const bySuite = new Map((runs.data?.runs ?? []).map((r) => [r.check_suite_id, r] as const));
    const cr = (checks.data?.check_runs ?? []).map((c) => {
      const run = bySuite.get(c.suite_id);
      return { key: `c${c.id}`, tone: statusOf(c.status, c.conclusion).tone, status: c.status as string, conclusion: c.conclusion, name: c.name, group: run?.name ?? c.app, run, started: c.started_at, done: c.completed_at, url: c.html_url };
    });
    const st = (checks.data?.statuses ?? []).map((s) => {
      const pending = s.state === "pending";
      const conclusion = pending ? null : s.state;
      return { key: `s${s.id}`, tone: statusOf(pending ? "pending" : "completed", conclusion).tone, status: pending ? "pending" : "completed", conclusion, name: s.context, group: "status", run: undefined as Run | undefined, started: null as string | null, done: null as string | null, url: s.target_url ?? "" };
    });
    return [...cr, ...st].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  }, [checks.data, runs.data]);
  const counts = rows.reduce((m, r) => ((m[r.tone] = (m[r.tone] ?? 0) + 1), m), {} as Record<string, number>);

  return (
    <>
      {commit.isError && <Alert>{errorText(commit.error)}</Alert>}
      {commit.data && (
        <section className="border border-border rounded-lg p-4 flex flex-wrap gap-6 items-center">
          <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs text-fg-muted">Commit{!isSha && <> · HEAD of <span className="mono">{refName}</span></>}</span>
            <span className="truncate max-w-[60ch]">
              <a href={commit.data.html_url} target="_blank" rel="noreferrer" className="mono text-[13px]">{short(commit.data.sha)}</a> · {commit.data.message.split("\n")[0]}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-fg-muted">Author</span>
            <span>{commit.data.author} · {ago(commit.data.date, now)}</span>
          </div>
          <div className="flex-1" />
          <div className="flex gap-4 text-[13px]">
            {!!counts.ok && <span className="text-ok">● {counts.ok} passed</span>}
            {!!counts.warn && <span className="text-warn">● {counts.warn} running</span>}
            {!!counts.bad && <span className="text-bad">● {counts.bad} failed</span>}
            {!!counts.muted && <span className="text-fg-subtle">○ {counts.muted} other</span>}
          </div>
        </section>
      )}
      <Section title="Commit checks" right={<Freshness q={checks} intervalS={POLL} />}>
        {checks.isError && <div className="p-3"><Alert>{errorText(checks.error)}</Alert></div>}
        {checks.isSuccess && !rows.length && <Empty>No check runs or statuses for this commit.</Empty>}
        {!!rows.length && (
          <div className="overflow-x-auto">
            <table className="dense">
              <thead><tr><th>Status</th><th>Check</th><th>Workflow</th><th>Duration</th><th></th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td><StatusText status={r.status} conclusion={r.conclusion} /></td>
                    <td>{r.name}</td>
                    <td className="text-fg-muted">{r.group}</td>
                    <td className="mono">{r.started ? dur(r.started, r.done, now) : "—"}</td>
                    <td className="text-right">{r.run ? <Link to={`/${owner}/${repo}/runs/${r.run.id}`}>open</Link> : r.url ? <a href={r.url} target="_blank" rel="noreferrer">GitHub ↗</a> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
