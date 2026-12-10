import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api, ApiError, errorText } from "@/api/client";
import type { Run, Workflow } from "@/api/types";
import type { DispatchResult } from "@shared/schemas";
import { Page } from "@/components/Layout";
import { Alert, Button, Empty, Input, Label, Section, Select } from "@/components/ui";
import { Freshness } from "@/components/Freshness";
import { useBranches, useRepo, useRepoParams } from "@/features/repo";
import { RunsTable } from "@/features/runs/RunsTable";
import { dispatchInputs, type DispatchInput } from "@/lib/yaml/dispatch";
import { every, useNow } from "@/lib/poll";
import { cn } from "@/lib/utils";

type Val = string | boolean;
const initial = (i: DispatchInput): Val => (i.type === "boolean" ? i.default === true || i.default === "true" : i.default !== undefined ? String(i.default) : i.type === "choice" ? (i.options?.[0] ?? "") : "");

function Field({ i, value, set, envs }: { i: DispatchInput; value: Val; set: (v: Val) => void; envs?: string[] }) {
  const id = `in-${i.name}`;
  const label = <Label htmlFor={id} hint={i.description}>{i.name}{i.required && <span className="text-bad"> *</span>} <span className="text-fg-subtle">· {i.type}</span></Label>;
  if (i.type === "boolean")
    return (
      <label className="flex items-start gap-2 text-[13px]">
        <input id={id} type="checkbox" checked={value === true} onChange={(e) => set(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
        <span className="flex flex-col"><span>{i.name} <span className="text-fg-subtle text-xs">· boolean</span></span>{i.description && <span className="text-xs text-fg-subtle">{i.description}</span>}</span>
      </label>
    );
  const opts = i.type === "choice" ? i.options : i.type === "environment" ? envs : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      {label}
      {opts?.length ? (
        <Select id={id} value={String(value)} onChange={(e) => set(e.target.value)}>
          {i.type === "environment" && !i.required && <option value="">—</option>}
          {opts.map((o) => <option key={o}>{o}</option>)}
        </Select>
      ) : (
        <Input id={id} type={i.type === "number" ? "number" : "text"} value={String(value)} onChange={(e) => set(e.target.value)} required={i.required} />
      )}
    </div>
  );
}

function DispatchForm({ wf, defaultBranch, canWrite }: { wf: Workflow; defaultBranch: string; canWrite: boolean }) {
  const { owner, repo, base } = useRepoParams();
  const nav = useNavigate();
  const branches = useBranches();
  const [ref, setRef] = useState(defaultBranch);
  const file = useQuery({ queryKey: ["file", owner, repo, ref, wf.path], queryFn: () => api<{ text: string; sha: string }>(`${base}/file?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(wf.path)}`), retry: false });
  const parsed = useMemo(() => {
    if (!file.data) return undefined;
    try {
      return dispatchInputs(file.data.text);
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [file.data]);
  const inputs = parsed && "inputs" in parsed ? parsed.inputs : [];
  const needsEnv = inputs.some((i) => i.type === "environment");
  const envs = useQuery({ queryKey: ["envs", owner, repo], queryFn: () => api<string[]>(`${base}/environments`), enabled: needsEnv, retry: false, staleTime: 5 * 60_000 });
  const [vals, setVals] = useState<Record<string, Val>>({});
  useEffect(() => setVals(Object.fromEntries(inputs.map((i) => [i.name, initial(i)]))), [file.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useMutation({
    mutationFn: () => api<DispatchResult>(`${base}/dispatch`, { method: "POST", body: { workflow: wf.id, ref, inputs: Object.fromEntries(Object.entries(vals).filter(([, v]) => v !== "")) } }),
    retry: false,
    onSuccess: (r) => r.workflow_run_id && nav(`/${owner}/${repo}/runs/${r.workflow_run_id}`),
  });
  // Network failure / 5xx / timeout: unknown whether GitHub created the run.
  const unknown = run.isError && !(run.error instanceof ApiError && run.error.status < 500);
  const missing = inputs.filter((i) => i.required && i.type !== "boolean" && vals[i.name] === "").map((i) => i.name);
  const runName = parsed && "inputs" in parsed ? parsed.runName : undefined;
  const runNameMissing = inputs.filter((i) => !runName?.includes(`inputs.${i.name}`)).map((i) => i.name);

  return (
    <form className="p-4 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ref" hint="The form is built from the workflow file on this branch.">Branch</Label>
        <Select id="ref" value={ref} onChange={(e) => setRef(e.target.value)}>
          {(branches.data ?? [{ name: defaultBranch }]).map((b) => <option key={b.name}>{b.name}</option>)}
        </Select>
      </div>
      {file.isPending && <div className="text-fg-muted text-[13px]">Loading {wf.path} @ {ref}…</div>}
      {file.isError && <Alert>{file.error instanceof ApiError && file.error.status === 404 ? `${wf.path} does not exist on ${ref}.` : errorText(file.error)}</Alert>}
      {parsed && "error" in parsed && <Alert>YAML error: {parsed.error}</Alert>}
      {parsed === null && <Alert kind="warn">{wf.path} on {ref} has no workflow_dispatch trigger.</Alert>}
      {inputs.map((i) => <Field key={i.name} i={i} value={vals[i.name] ?? initial(i)} set={(v) => setVals((s) => ({ ...s, [i.name]: v }))} envs={envs.data} />)}
      {parsed && "inputs" in parsed && !inputs.length && <div className="text-[13px] text-fg-muted">No inputs.</div>}
      {!!runNameMissing.length && <Alert kind="warn">run-name does not include {runNameMissing.join(", ")}: past runs won't show these parameters.</Alert>}
      {unknown && (
        <Alert kind="warn">
          Unknown whether the run was created ({errorText(run.error)}). Check the <a href={`${wf.html_url}`} target="_blank" rel="noreferrer">workflow's runs on GitHub</a> before retrying.
        </Alert>
      )}
      {run.isError && !unknown && <Alert>{errorText(run.error)}</Alert>}
      {run.isSuccess && !run.data.workflow_run_id && <Alert kind="warn">Dispatched, but GitHub returned no run id. <a href={wf.html_url} target="_blank" rel="noreferrer">Open runs ↗</a></Alert>}
      <div className="flex items-center gap-3">
        <Button variant="primary" type="submit" disabled={!canWrite || !parsed || !("inputs" in parsed) || run.isPending || !!missing.length}>
          {run.isPending ? "Starting…" : unknown ? "Retry run" : "Run workflow"}
        </Button>
        {!canWrite && <span className="text-xs text-fg-muted">Write access required.</span>}
        {!!missing.length && canWrite && <span className="text-xs text-fg-muted">Required: {missing.join(", ")}</span>}
      </div>
    </form>
  );
}

export function Builds() {
  const { owner, repo, base } = useRepoParams();
  const repoQ = useRepo();
  const [sp, setSp] = useSearchParams();
  const now = useNow(5000);
  const wfs = useQuery({ queryKey: ["workflows", owner, repo], queryFn: () => api<{ default_branch: string; workflows: Workflow[] }>(`${base}/workflows`), staleTime: 60_000 });
  const list = (wfs.data?.workflows ?? []).filter((w) => w.dispatchable && w.state === "active");
  const sel = list.find((w) => String(w.id) === sp.get("workflow")) ?? list[0];
  const runs = useQuery({
    queryKey: ["runs", owner, repo, "wf", sel?.id],
    queryFn: () => api<{ runs: Run[] }>(`${base}/runs?workflow=${sel!.id}&per_page=20`),
    enabled: !!sel,
    refetchInterval: every(20_000),
  });
  const canWrite = !!repoQ.data?.permissions?.push;

  return (
    <Page wide>
      {wfs.isError && <Alert>{errorText(wfs.error)}</Alert>}
      <div className="flex flex-wrap gap-5 items-start">
        <Section title="Manual workflows" className="flex-[1_1_240px] max-w-full md:max-w-[300px]">
          {wfs.isPending && <Empty>Loading…</Empty>}
          {wfs.isSuccess && !list.length && <Empty>No active workflows with workflow_dispatch on {wfs.data.default_branch}.</Empty>}
          {list.map((w) => (
            <button key={w.id} onClick={() => setSp({ workflow: String(w.id) })} className={cn("w-full text-left px-4 py-2.5 border-b border-border-soft last:border-b-0 flex flex-col cursor-pointer hover:bg-panel", w.id === sel?.id && "bg-muted")}>
              <span className="font-medium">{w.name}</span>
              <span className="mono text-xs text-fg-muted">{w.path}</span>
            </button>
          ))}
        </Section>
        <div className="flex-[999_1_520px] min-w-0 flex flex-col gap-5">
          {sel && wfs.data && (
            <Section title={<>Run <span className="mono font-normal">{sel.name}</span></>} right={<a href={sel.html_url} target="_blank" rel="noreferrer" className="text-xs">GitHub ↗</a>}>
              <DispatchForm key={sel.id} wf={sel} defaultBranch={repoQ.data?.default_branch ?? wfs.data.default_branch} canWrite={canWrite} />
            </Section>
          )}
          {sel && (
            <Section title="Recent runs" right={<Freshness q={runs} intervalS={20} />}>
              {runs.isError && <div className="p-3"><Alert>{errorText(runs.error)}</Alert></div>}
              {runs.isSuccess && !runs.data.runs.length && <Empty>No runs yet.</Empty>}
              {!!runs.data?.runs.length && <RunsTable runs={runs.data.runs} now={now} branch />}
            </Section>
          )}
        </div>
      </div>
    </Page>
  );
}
