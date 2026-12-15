import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Search, Star } from "lucide-react";
import { api, errorText } from "@/api/client";
import type { ActionHit, ActionInfo } from "@/api/types";
import { Input } from "@/components/ui";

const infoKey = (uses: string) => ["action-info", uses];
const fetchInfo = (uses: string) => api<ActionInfo>(`/api/actions/info?uses=${encodeURIComponent(uses)}`);

/** Inputs of the action in a step's `uses` as `KV` hints; undefined for local/docker/expression refs or while loading. */
export function useActionHints(uses: unknown) {
  const u = typeof uses === "string" && /^[\w.-]+\/[\w.-]+(\/[^@\s]+)?@[^\s$]+$/.test(uses) ? uses : "";
  const q = useQuery({ queryKey: infoKey(u), queryFn: () => fetchInfo(u), enabled: !!u, staleTime: Infinity, retry: false });
  return q.data?.inputs.map((i) => ({ key: i.key, required: i.required && i.default === undefined, description: i.description }));
}

/** Catalog search under a `uses` step: pick an action → `owner/repo@version` and its required inputs (without defaults) in `with`. */
export function ActionSearch({ onPick, onClose }: { onPick: (uses: string, withKeys: string[]) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const qc = useQueryClient();
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const hits = useQuery({ queryKey: ["action-search", q], queryFn: () => api<{ results: ActionHit[] }>(`/api/actions/search?q=${encodeURIComponent(q)}`), enabled: q.length >= 2, staleTime: 600_000, retry: false });
  const pick = async (h: ActionHit) => {
    setErr("");
    try {
      const info = await qc.fetchQuery({ queryKey: infoKey(h.repo), queryFn: () => fetchInfo(h.repo), staleTime: Infinity });
      const uses = `${h.repo}@${info.version}`;
      qc.setQueryData(infoKey(uses), info);
      onPick(uses, info.inputs.filter((i) => i.required && i.default === undefined).map((i) => i.key));
      onClose();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <div className="flex flex-col gap-1 border border-border rounded-md p-1.5 bg-bg">
      <Input autoFocus aria-label="Search actions" placeholder="search actions, e.g. setup node" className="text-[12px]" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} />
      {hits.isFetching && <span className="text-[11px] text-fg-subtle">Searching…</span>}
      {hits.isError && <span className="text-[11px] text-bad">{errorText(hits.error)}</span>}
      {err && <span className="text-[11px] text-bad">{err}</span>}
      {hits.data && !hits.data.results.length && <span className="text-[11px] text-fg-subtle">Nothing found</span>}
      <ul aria-label="Action results" className="flex flex-col max-h-64 overflow-y-auto">
        {hits.data?.results.map((h) => (
          <li key={h.repo}>
            <button type="button" onClick={() => pick(h)} className="w-full text-left rounded px-1.5 py-1 hover:bg-muted cursor-pointer flex flex-col">
              <span className="flex items-center gap-1 text-[12px]">
                <span className="truncate">{h.name}</span>
                {h.verified && <BadgeCheck size={12} className="text-accent shrink-0" aria-label="verified creator" />}
                {h.stars !== null && <span className="ml-auto flex items-center gap-0.5 text-[11px] text-fg-subtle shrink-0"><Star size={10} aria-hidden />{h.stars}</span>}
              </span>
              <span className="mono text-[11px] text-fg-muted truncate">{h.repo}</span>
              {h.description && <span className="text-[11px] text-fg-subtle line-clamp-2">{h.description}</span>}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onClose} className="self-end text-[11px] text-fg-muted hover:text-fg cursor-pointer">Close</button>
    </div>
  );
}

export function SearchButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title="Search GitHub Marketplace" onClick={onClick} className="rounded p-0.5 text-fg-muted hover:text-fg hover:bg-muted cursor-pointer">
      <Search size={12} aria-hidden />
    </button>
  );
}
