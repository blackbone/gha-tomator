import { useQueries } from "@tanstack/react-query";
import { repoPath } from "@/api/client";
import { ErrorText } from "@/components/ErrorText";
import { Alert, Empty } from "@/components/ui";
import { runsQuery } from "@/features/actions/tools";
import { RunsTable } from "@/features/runs/RunsTable";
import { useNow } from "@/lib/poll";

/** DAG View side panel: newest runs of the clicked frame's workflows (by file name) on `branch` ("" = all), as on Actions. */
export function RunsPanel({ owner, repo, workflows, branch }: { owner: string; repo: string; workflows: string[] | null; branch: string }) {
  const base = repoPath(owner, repo);
  const now = useNow(5000);
  const qs = useQueries({ queries: (workflows ?? []).map((w) => runsQuery(owner, repo, base, new URLSearchParams({ per_page: "30", workflow: w, ...(branch && { branch }) }).toString())) });
  if (!workflows) return <Empty>Select a workflow or job to see its runs.</Empty>;
  if (!workflows.length) return <Empty>No entry workflow calls this file.</Empty>;
  const runs = qs.flatMap((q) => q.data?.runs ?? []).sort((a, b) => b.id - a.id).slice(0, 30);
  const error = qs.find((q) => q.isError)?.error;
  return (
    <div className="flex flex-col">
      <div className="px-3 py-2 border-b border-border-soft text-[12px] text-fg-muted">
        Runs of <span className="mono text-fg">{workflows.join(", ")}</span>
      </div>
      {error && <div className="p-3"><Alert><ErrorText error={error} /></Alert></div>}
      {runs.length ? <RunsTable runs={runs} now={now} branch /> : qs.some((q) => q.isPending) ? <Empty>Loading…</Empty> : !error && <Empty>No runs yet.</Empty>}
    </div>
  );
}
