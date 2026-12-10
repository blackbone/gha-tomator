import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { api, ApiError, errorText, repoPath } from "@/api/client";
import { orgSsoUrl } from "@/api/sso";
import type { Installation, Perms, RepoItem, Run } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Button, Input, Pill } from "@/components/ui";
import { StatusText } from "@/components/status";
import { useMe } from "@/features/auth/auth";
import { ago } from "@/lib/utils";

export const access = (p?: Perms) => (!p ? "—" : p.admin ? "admin" : p.maintain ? "maintain" : p.push ? "write" : p.triage ? "triage" : "read");
const installUrl = (slug: string | null | undefined) => (slug ? `https://github.com/apps/${slug}/installations/new` : "https://github.com/settings/installations");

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

const ssoUrlOf = (e: unknown) => (e instanceof ApiError ? e.ssoUrl : undefined);
const SsoNotice = ({ org, url }: { org: string; url: string }) => (
  <Alert kind="warn"><a href={url} target="_blank" rel="noreferrer">Authorize for {org} (SAML SSO) ↗</a></Alert>
);

const PREVIEW = 5;
function Group({ inst, me, filter, slug, ssoHidden }: { inst: Installation; me: string; filter: string; slug: string | null; ssoHidden: boolean }) {
  const [all, setAll] = useState(false);
  const q = useInfiniteQuery({
    queryKey: ["inst-repos", inst.id],
    queryFn: ({ pageParam }) => api<{ total: number; repos: RepoItem[]; sso_partial?: string[] }>(`/api/installations/${inst.id}/repos?per_page=100&page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (pages.reduce((n, p) => n + p.repos.length, 0) < last.total ? pages.length + 1 : undefined),
    staleTime: 60_000,
  });
  const wantAll = all || !!filter;
  useEffect(() => {
    if (wantAll && q.hasNextPage && !q.isFetchingNextPage) q.fetchNextPage();
  }, [wantAll, q.hasNextPage, q.isFetchingNextPage, q]);
  const repos = useMemo(() => (q.data?.pages.flatMap((p) => p.repos) ?? []).sort((a, b) => Date.parse(b.pushed_at) - Date.parse(a.pushed_at)), [q.data]);
  const f = filter.toLowerCase();
  const shown = filter ? repos.filter((r) => r.full_name.toLowerCase().includes(f)) : all ? repos : repos.slice(0, PREVIEW);
  const total = q.data?.pages[0]?.total ?? 0;
  if (filter && q.isSuccess && !shown.length && !q.hasNextPage) return null;
  const personal = inst.account.login === me;
  const ssoUrl = ssoUrlOf(q.error);
  const sso = ssoUrl ?? (ssoHidden || q.data?.pages.some((p) => p.sso_partial?.length) ? orgSsoUrl(inst.account.login) : undefined);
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
      {sso && <div className="p-3"><SsoNotice org={inst.account.login} url={sso} /></div>}
      {q.isError && !ssoUrl && <div className="p-3"><Alert>{errorText(q.error)}</Alert></div>}
      {q.isPending && <div className="px-4 py-3 border-t border-border-soft text-fg-muted text-[13px]">Loading…</div>}
      {shown.map((r) => (
        <Link key={r.id} to={`/${r.owner}/${r.name}/actions`} className="flex flex-wrap gap-4 items-center px-4 py-3 border-t border-border-soft text-fg hover:bg-panel hover:no-underline">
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
          <button className="text-accent cursor-pointer" onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>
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

export function Repos() {
  const me = useMe().data!;
  const [filter, setFilter] = useState("");
  const q = useQuery({ queryKey: ["installations"], queryFn: () => api<{ total: number; installations: Installation[]; sso_partial?: string[] }>("/api/installations") });
  const ssoOrgs = useMemo(() => new Set(q.data?.sso_partial), [q.data]);
  const ssoUrl = ssoUrlOf(q.error);
  const insts = useMemo(
    () => [...(q.data?.installations ?? [])].sort((a, b) => (a.account.login === me.login ? -1 : b.account.login === me.login ? 1 : a.account.login.localeCompare(b.account.login))),
    [q.data, me.login],
  );

  if (q.isSuccess && !insts.length)
    return (
      <Page>
        <div className="border border-border rounded-xl bg-panel p-8 flex flex-col gap-4 items-start max-w-lg mx-auto mt-10">
          <h1 className="text-xl font-semibold m-0">App not installed</h1>
          <p className="text-fg-muted text-[13px] m-0">Install the githubkins GitHub App on your account or organization and pick the repositories it may access. Your own repository permissions still apply.</p>
          <div className="flex gap-2">
            <a href={installUrl(me.appSlug)} target="_blank" rel="noreferrer"><Button variant="primary">Install on GitHub ↗</Button></a>
            <Button onClick={() => q.refetch()} disabled={q.isFetching}>{q.isFetching ? "Checking…" : "Check again"}</Button>
          </div>
        </div>
      </Page>
    );

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 text-2xl font-semibold">Repositories</h1>
        <div className="flex-1" />
        <a href={installUrl(me.appSlug)} target="_blank" rel="noreferrer" className="text-[13px]">Add repositories on GitHub ↗</a>
      </div>
      <Input aria-label="Search repositories" placeholder="Search repositories" value={filter} onChange={(e) => setFilter(e.target.value)} className="py-2" autoFocus />
      {q.isPending && <div className="text-fg-muted">Loading installations…</div>}
      {q.isError && <Alert>{errorText(q.error)}{ssoUrl && <> · <a href={ssoUrl} target="_blank" rel="noreferrer">Authorize ↗</a></>}</Alert>}
      {[...ssoOrgs].some((id) => !insts.some((i) => String(i.account.id) === id)) && <Alert kind="warn">Some organizations are hidden until you authorize your token for their SAML SSO on GitHub.</Alert>}
      {insts.map((i) => <Group key={i.id} inst={i} me={me.login} filter={filter.trim()} slug={me.appSlug} ssoHidden={ssoOrgs.has(String(i.account.id))} />)}
      <span className="text-xs text-fg-subtle">Only repos where the App is installed and you have access are listed. Read-only repos show workflows and runs, without Run or Publish.</span>
    </Page>
  );
}
