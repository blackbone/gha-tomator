import { Link } from "react-router";
import type { Run } from "@/api/types";
import { StatusText } from "@/components/status";
import { useRepoParams } from "@/features/repo";
import { ago, short } from "@/lib/utils";

export const ciSha = (r: Run) => r.referenced_workflows.find((w) => w.ref?.endsWith("/ci") || w.path.endsWith("@ci"))?.sha ?? r.referenced_workflows[0]?.sha;

export function RunsTable({ runs, now, branch = false }: { runs: Run[]; now: number; branch?: boolean }) {
  const { owner, repo } = useRepoParams();
  return (
    <div className="overflow-x-auto">
      <table className="dense">
        <thead><tr><th>Status</th><th>Run</th>{branch && <th>Branch / SHA</th>}<th>Event</th><th>CI SHA</th><th>Started</th></tr></thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id}>
              <td><StatusText status={r.status} conclusion={r.conclusion} /></td>
              <td className="max-w-[44ch] truncate">
                <Link to={`/${owner}/${repo}/runs/${r.id}`}>{r.name} #{r.run_number}</Link>
                {r.display_title && r.display_title !== r.name && <span className="text-fg-muted"> · {r.display_title}</span>}
              </td>
              {branch && <td><span>{r.head_branch}</span> · <span className="mono text-fg-muted">{short(r.head_sha, 7)}</span></td>}
              <td className="text-fg-muted">{r.event}</td>
              <td className="mono">{short(ciSha(r), 7)}</td>
              <td className="text-fg-muted">{ago(r.run_started_at ?? r.created_at, now)}{r.actor && ` · ${r.actor}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
