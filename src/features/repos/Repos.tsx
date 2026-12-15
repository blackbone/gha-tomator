import { useInfiniteQuery, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Link, Navigate, useNavigate } from "react-router";
import { api, errorText, repoPath } from "@/api/client";
import type { Installation, RepoItem, Run } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Button, Input, Pill } from "@/components/ui";
import { StatusText } from "@/components/status";
import { useMe } from "@/features/auth/auth";
import { installUrl, useInstallations } from "@/features/auth/Install";
import { ago } from "@/lib/utils";
import { useWebMcpTools } from "@/lib/webmcp";
import { orderInstallations } from "./order";
import { noMatches, type ReposData } from "./search";
import { access, instRepos, loadedRepos, pickerTools, PREVIEW, shownRepos } from "./tools";
import { orgSsoUrl } from "@/api/sso";
import { ErrorText, ssoUrlOf } from "@/components/ErrorText";

function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setSeen(true));
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

function LastRun({ repo }: { repo: RepoItem }) {
  const [ref, seen] = useInView<HTMLSpanElement>();
  const q = useQuery({ queryKey: ["last-run", repo.full_name], queryFn: () => api<Run | null>(`${repoPath(repo.owner, repo.name)}/last-run`), enabled: seen, staleTime: Infinity, retry: false });
  return (
    <span ref={ref} className="contents">
      <span className="text-[13px] w-28">
        {q.data ? <StatusText status={q.data.status} conclusion={q.data.conclusion} /> : q.isSuccess ? <span className="text-fg-subtle">○ no runs</span> : q.isError ? <span className="text-fg-subtle">—</span> : <span className="text-fg-subtle">…</span>}
      </span>
      <span className="text-xs text-fg-muted w-24 text-right">{ago(q.data?.created_at ?? repo.pushed_at)}</span>
    </span>
  );
}

type GroupProps = { inst: Installation; me: string; filter: string; slug: string | null; ssoHidden: boolean; all: boolean; onToggle(id: number): void };
function Group({ inst, me, filter, slug, ssoHidden, all, onToggle }: GroupProps) {
  const q = useInfiniteQuery(instRepos(inst.id));
  const wantAll = all || !!filter;
  useEffect(() => {
    // a failed page stays failed (its error is shown) until "Check again", instead of refetching in a loop
    if (wantAll && q.hasNextPage && !q.isFetchingNextPage && !q.isFetchNextPageError) q.fetchNextPage();
  }, [wantAll, q.hasNextPage, q.isFetchingNextPage, q.isFetchNextPageError, q]);
  const repos = useMemo(() => loadedRepos(q.data), [q.data]);
  const shown = useMemo(() => shownRepos(repos, filter, all), [repos, filter, all]);
  const total = q.data?.pages[0]?.total ?? 0;
  const ssoUrl = ssoUrlOf(q.error);
  const sso = ssoUrl ?? (ssoHidden || q.data?.pages.some((p) => p.sso_partial?.length) ? orgSsoUrl(inst.account.login) : undefined);
  // a group without matches drops out of a search, unless it still has to show its SSO notice (spec §6.0 p.4)
  if (filter && q.isSuccess && !shown.length && !q.hasNextPage && !sso) return null;
  const personal = inst.account.login === me;
  return (
    <section className={`border rounded-lg overflow-hidden ${personal ? "border-accent/40" : "border-border"}`}>
      <div className="px-4 py-2.5 bg-panel flex items-center gap-2.5 flex-wrap">
        <img src={inst.account.avatar_url} alt="" className={`w-5 h-5 ${inst.account.type === "User" ? "rounded-full" : "rounded"}`} />
        <span className="mono font-semibold">{inst.account.login}</span>
        <span className="text-xs text-fg-muted">
          {personal ? "Personal · you" : inst.account.type === "User" ? "User" : "Organization"} · {total} repos{inst.repository_selection === "selected" ? " selected" : ""}
        </span>
        <div className="flex-1" />
        <a href={inst.html_url} target="_blank" rel="noreferrer" className="text-xs">Manage on GitHub ↗</a>
      </div>
      {sso && <div className="p-3"><Alert kind="warn"><a href={sso} target="_blank" rel="noreferrer">Authorize for {inst.account.login} (SAML SSO) ↗</a></Alert></div>}
      {q.isError && !ssoUrl && <div className="p-3"><Alert>{errorText(q.error)}</Alert></div>}
      {q.isPending && <div className="px-4 py-3 border-t border-border-soft text-fg-muted text-[13px]">Loading…</div>}
      {shown.map((r) => (
        <Link key={r.id} to={`/${r.owner}/${r.name}/actions`} className={`flex flex-wrap gap-4 items-center px-4 py-3 border-t border-border-soft text-fg hover:bg-panel hover:no-underline ${r.archived ? "opacity-60" : ""}`}>
          <span className="mono text-[13px] flex-[1_1_220px]">
            {r.name}
            {r.private && <span className="text-fg-subtle"> · private</span>}
            {r.archived && <span className="text-fg-subtle"> · archived</span>}
          </span>
          <Pill>{access(r.permissions)}</Pill>
          <LastRun repo={r} />
        </Link>
      ))}
      {!filter && total > PREVIEW && (
        <div className="px-4 py-2.5 border-t border-border-soft flex justify-between text-[13px] text-fg-muted">
          <span>{shown.length} of {total}</span>
          <button className="text-accent cursor-pointer" onClick={() => onToggle(inst.id)}>{all ? "Show less" : "Show all"}</button>
        </div>
      )}
      {q.isSuccess && total === 0 && (
        <div className="px-4 py-3 border-t border-border-soft text-[13px] text-fg-muted">
          No repositories selected. <a href={installUrl(slug)} target="_blank" rel="noreferrer">Add on GitHub ↗</a>
        </div>
      )}
    </section>
  );
}

/** Spec §6.0 p.4: true once every installation's full list is loaded and none of it matches `filter`. */
function useNoMatches(insts: readonly Installation[], filter: string, complete: boolean) {
  const qc = useQueryClient();
  const subscribe = useCallback((cb: () => void) => qc.getQueryCache().subscribe(cb), [qc]);
  const f = complete ? filter.toLowerCase() : "";
  return useSyncExternalStore(subscribe, () => !!f && noMatches(insts.map((i) => qc.getQueryState<ReposData>(instRepos(i.id).queryKey)), f));
}

function NoMatches({ onClear }: { onClear: () => void }) {
  return (
    <div className="border border-border rounded-lg px-4 py-8 flex flex-col items-center gap-3 text-center">
      <img src="/tomator/tomator-search.webp" alt="" width={96} height={96} className="w-24 h-24" />
      <p className="m-0 text-fg font-medium">No repositories found</p>
      <Button onClick={onClear}>Clear search</Button>
    </div>
  );
}

// `Input` takes no ref; the id lets "Clear search" return focus to the field
const SEARCH_ID = "repo-search";

export function Repos() {
  const me = useMe().data!;
  const [filter, setFilter] = useState("");
  // groups showing every repo ("Show all"); lifted here so open_actions sees the same links
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = useCallback((id: number) => setExpanded((s) => {
    const n = new Set(s);
    if (!n.delete(id)) n.add(id);
    return n;
  }), []);
  const q = useInstallations();
  const qc = useQueryClient();
  const navigate = useNavigate();
  // only lists without data (what resetQueries leaves), not search/"Show all" page loads or focus refetches
  const checking = useIsFetching({ queryKey: ["inst-repos"], predicate: (x) => x.state.data === undefined }) > 0 || q.isFetching;
  const insts = useMemo(() => orderInstallations(q.data?.installations ?? [], me.login), [q.data, me.login]);
  // org ids the installations list hid or flagged until the token is SAML-authorized
  const ssoOrgs = useMemo(() => new Set(q.data?.sso_partial), [q.data?.sso_partial]);
  const search = filter.trim();
  // WebMCP: registered while the picker is mounted; flushSync commits the search so open_actions sees its links at once
  const tools = useMemo(
    () => pickerTools({ qc, me: me.login, insts, filter: search, expanded, navigate, search: (v) => flushSync(() => setFilter(v)) }),
    [qc, me.login, insts, search, expanded, navigate],
  );
  useWebMcpTools(tools);
  // any org hidden or flagged for SSO makes the results partial: no "nothing found" then
  const none = useNoMatches(insts, search, q.isSuccess && !ssoOrgs.size);

  if (q.isSuccess && !insts.length) return <Navigate to="/install" replace />;

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 text-2xl font-semibold">Repositories</h1>
        <div className="flex-1" />
        <a href={installUrl(me.appSlug)} target="_blank" rel="noreferrer" className="text-[13px]">Add repositories on GitHub ↗</a>
      </div>
      <Input id={SEARCH_ID} aria-label="Search repositories" placeholder="Search repositories" value={filter} onChange={(e) => setFilter(e.target.value)} className="py-2" autoFocus />
      {q.isPending && <div className="text-fg-muted">Loading installations…</div>}
      {q.isError && <Alert><ErrorText error={q.error} /></Alert>}
      {[...ssoOrgs].some((id) => !insts.some((i) => String(i.account.id) === id)) && <Alert kind="warn">Some organizations are hidden until you authorize your token for their SAML SSO on GitHub.</Alert>}
      {insts.map((i) => <Group key={i.id} inst={i} me={me.login} filter={search} slug={me.appSlug} ssoHidden={ssoOrgs.has(String(i.account.id))} all={expanded.has(i.id)} onToggle={toggle} />)}
      {none && <NoMatches onClear={() => { setFilter(""); document.getElementById(SEARCH_ID)?.focus(); }} />}
      <div className="border border-border rounded-lg px-4 py-3 flex flex-wrap items-center gap-3 text-[13px] text-fg-muted">
        <span className="flex-[1_1_320px]">
          <span className="text-fg font-medium">Don't see an organization?</span> An org owner must{" "}
          <a href={installUrl(me.appSlug)} target="_blank" rel="noreferrer">install the App ↗</a> on it, or a member can request it there. Orgs that restrict GitHub App access must also approve it.
        </span>
        {/* repo lists are cached too: reset (not invalidate) so only page 1 reloads; search fetches the rest on demand */}
        <Button onClick={() => { q.refetch(); qc.resetQueries({ queryKey: ["inst-repos"] }); }} disabled={checking}>{checking ? "Checking…" : "Check again"}</Button>
      </div>
      <span className="text-xs text-fg-subtle">Only repos where the App is installed and you have access are listed. Read-only repos show workflows and runs, without Run or Publish.</span>
    </Page>
  );
}
