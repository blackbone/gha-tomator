import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText } from "@/api/client";
import type { CheckRun, Commit, CommitStatus, Run } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Empty, Input, Label, Section, Select } from "@/components/ui";
import { StatusText, statusOf } from "@/components/status";
import { Freshness } from "@/components/Freshness";
import { useBranches, useRepo, useRepoParams } from "@/features/repo";
import { every, useNow } from "@/lib/poll";
import { ago, dur, short } from "@/lib/utils";
import { RunsTable } from "@/features/runs/RunsTable";

const POLL = 30;

export function Checks() {
  const { owner, repo, base } = useRepoParams();
  const [sp, setSp] = useSearchParams();
  const repoQ = useRepo();
  const branches = useBranches();
  const shaParam = sp.get("sha");
  const branch = shaParam ? null : (sp.get("branch") ?? repoQ.data?.default_branch ?? null);
  const ref = shaParam ?? branch;
  const [shaInput, setShaInput] = useState(shaParam ?? "");
  const now = useNow(5000);

  const commit = useQuery({ queryKey: ["commit", owner, repo, ref], queryFn: () => api<Commit>(`${base}/commit/${encodeURIComponent(ref!)}`), enabled: !!ref, refetchInterval: branch ? every(POLL * 1000) : false });
  const sha = commit.data?.sha;
  const checks = useQuery({ queryKey: ["checks", owner, repo, sha], queryFn: () => api<{ check_runs: CheckRun[]; statuses: CommitStatus[] }>(`${base}/checks/${sha}`), enabled: !!sha, refetchInterval: every(POLL * 1000) });
  const runs = useQuery({ queryKey: ["runs", owner, repo, "sha", sha], queryFn: () => api<{ runs: Run[] }>(`${base}/runs?head_sha=${sha}`), enabled: !!sha, refetchInterval: every(POLL * 1000) });

  const rows = useMemo(() => {
    const suiteName = new Map((runs.data?.runs ?? []).map((r) => [r.check_suite_id, r] as const));
    const cr = (checks.data?.check_runs ?? []).map((c) => {
      const run = suiteName.get(c.suite_id);
      return { key: `c${c.id}`, s: statusOf(c.status, c.conclusion), status: c.status, conclusion: c.conclusion, name: c.name, group: run?.name ?? c.app, run, started: c.started_at, done: c.completed_at, url: c.html_url };
    });
    const st = (checks.data?.statuses ?? []).map((s) => ({
      key: `s${s.id}`, s: statusOf(s.state === "pending" ? "pending" : "completed", s.state === "pending" ? null : s.state), status: s.state === "pending" ? "pending" : "completed", conclusion: s.state === "pending" ? null : s.state === "error" ? "error" : s.state,
      name: s.context, group: "status", run: undefined, started: null as string | null, done: null as string | null, url: s.target_url ?? "",
    }));
    return [...cr, ...st].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  }, [checks.data, runs.data]);
  const counts = rows.reduce((m, r) => ((m[r.s.tone] = (m[r.s.tone] ?? 0) + 1), m), {} as Record<string, number>);

  return (
    <Page wide>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="br">Branch</Label>
          <Select id="br" className="min-w-44" value={branch ?? ""} onChange={(e) => setSp({ branch: e.target.value })}>
            {shaParam && <option value="">—</option>}
            {(branches.data ?? (branch ? [{ name: branch }] : [])).map((b) => <option key={b.name}>{b.name}</option>)}
          </Select>
        </div>
        <span className="text-fg-subtle pb-2">or</span>
        <form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); const v = shaInput.trim(); setSp(v ? { sha: v } : {}); }}>
          <Label htmlFor="sha">SHA</Label>
          <Input id="sha" className="mono w-52" placeholder="commit SHA" value={shaInput} onChange={(e) => setShaInput(e.target.value)} />
        </form>
        <div className="flex-1" />
        <span className="pb-2"><Freshness q={checks} intervalS={POLL} /></span>
      </div>

      {commit.isError && <Alert>{errorText(commit.error)}</Alert>}
      {commit.data && (
        <section className="border border-border rounded-lg p-4 flex flex-wrap gap-6 items-center">
          <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs text-fg-muted">Commit{branch && <> · HEAD of <span className="mono">{branch}</span></>}</span>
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

      <Section title="Commit checks">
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
                    <td className="text-right">
                      {r.run ? <Link to={`/${owner}/${repo}/runs/${r.run.id}`}>open</Link> : r.url ? <a href={r.url} target="_blank" rel="noreferrer">GitHub ↗</a> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title={<span className="flex gap-3 items-center">Runs on this SHA {sha && <span className="text-xs text-fg-muted font-normal mono">head_sha = {short(sha)}</span>}</span>}>
        {runs.isError && <div className="p-3"><Alert>{errorText(runs.error)}</Alert></div>}
        {runs.isSuccess && !runs.data.runs.length && <Empty>No workflow runs for this commit.</Empty>}
        {!!runs.data?.runs.length && <RunsTable runs={runs.data.runs} now={now} />}
      </Section>
    </Page>
  );
}
