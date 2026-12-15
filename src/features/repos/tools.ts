import { infiniteQueryOptions, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { api, errorText } from "@/api/client";
import type { Installation, Perms, RepoItem } from "@/api/types";
import type { WebMcpTool } from "@/lib/webmcp";
import { orderInstallations, orderRepos } from "./order";

export type RepoPage = { total: number; repos: RepoItem[]; sso_partial?: string[] };
type Installations = { installations: Installation[]; sso_partial?: string[] };

export const access = (p?: Perms) => (!p ? "—" : p.admin ? "admin" : p.maintain ? "maintain" : p.push ? "write" : p.triage ? "triage" : "read");

/** Repos already loaded across pages. */
export const loaded = (pages: readonly RepoPage[]) => pages.reduce((n, p) => n + p.repos.length, 0);

const nextPage = (last: RepoPage, pages: RepoPage[]) => (loaded(pages) < last.total ? pages.length + 1 : undefined);

/** One installation's repos, 100 per page. Shared by the picker group and the WebMCP tools. */
export const instRepos = (id: number) =>
  infiniteQueryOptions({
    queryKey: ["inst-repos", id],
    queryFn: ({ pageParam }) => api<RepoPage>(`/api/installations/${id}/repos?per_page=100&page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: nextPage,
    staleTime: 60_000,
  });

/** Loaded pages in display order. */
export const loadedRepos = (data?: InfiniteData<RepoPage>) => orderRepos(data?.pages.flatMap((p) => p.repos) ?? []);

/** The picker's search rule: case-insensitive substring of `owner/name`; `filter` is already lowercased. */
export const matches = (r: RepoItem, filter: string) => r.full_name.toLowerCase().includes(filter);

export const matching = (repos: readonly RepoItem[], filter: string) => {
  const f = filter.toLowerCase();
  return repos.filter((r) => matches(r, f));
};

export const PREVIEW = 5;
/** Repo links a group shows: every loaded match while searching, else all loaded repos or the first PREVIEW. */
export const shownRepos = (repos: readonly RepoItem[], filter: string, all: boolean) => (filter ? matching(repos, filter) : all ? repos : repos.slice(0, PREVIEW));

const actionsPath = (r: RepoItem) => `/${r.owner}/${r.name}/actions`;

/** The current picker screen as the tools see it (latest render). */
export interface PickerView {
  qc: QueryClient;
  me: string;
  insts: readonly Installation[];
  filter: string;
  expanded: ReadonlySet<number>;
  /** Sets the search field and commits the render synchronously. */
  search(filter: string): void;
  navigate(path: string): void;
}

/** How long search_repositories waits for installations and pages before reporting what is still loading. */
export const SEARCH_WAIT_MS = 15_000;
const MAX_RESULTS = 100;
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

const fail = (message: string): never => {
  throw new Error(message);
};

/** Resolves true once `ready()` holds, re-checking on every query cache event, or false after `ms`. */
function until(qc: QueryClient, ready: () => boolean, ms: number) {
  return new Promise<boolean>((resolve) => {
    if (ready()) return resolve(true);
    const done = (ok: boolean) => {
      unsubscribe();
      clearTimeout(timer);
      resolve(ok);
    };
    const unsubscribe = qc.getQueryCache().subscribe(() => ready() && done(true));
    const timer = setTimeout(() => done(false), ms);
  });
}

const groupState = (qc: QueryClient, id: number) => qc.getQueryState(instRepos(id).queryKey);

/** A group is settled when it failed or holds every page. The picker group itself fetches the rest while a search is set. */
function settled(qc: QueryClient, id: number) {
  const s = groupState(qc, id);
  if (!s) return false;
  if (s.status === "error") return true;
  const last = s.data?.pages.at(-1);
  return s.status === "success" && s.fetchStatus === "idle" && !!last && nextPage(last, s.data!.pages) === undefined;
}

const SEARCH_OUTPUT = {
  type: "object",
  properties: {
    query: { type: "string" },
    complete: { type: "boolean", description: "False while some accounts are still loading, failed or need SAML SSO; repositories then lists only what loaded." },
    total: { type: "integer", description: "Number of matches; repositories holds at most 100." },
    repositories: {
      type: "array",
      items: {
        type: "object",
        properties: {
          repository: { type: "string", description: "owner/name, accepted by open_actions." },
          account: { type: "string" },
          access: { type: "string", enum: ["admin", "maintain", "write", "triage", "read", "—"] },
          private: { type: "boolean" },
          archived: { type: "boolean" },
        },
        required: ["repository", "account", "access", "private", "archived"],
      },
    },
    incomplete: {
      type: "array",
      items: { type: "object", properties: { account: { type: ["string", "null"] }, reason: { type: "string" } }, required: ["account", "reason"] },
    },
  },
  required: ["query", "complete", "total", "repositories", "incomplete"],
};

async function search(view: PickerView, input: Record<string, unknown>) {
  const raw = input.query;
  const query = typeof raw === "string" ? raw.trim() : fail("query must be a string.");
  if (!query) fail("query must not be blank.");
  if (query.length > 100) fail("query must be at most 100 characters.");
  const { qc, me } = view;
  view.search(query);

  const deadline = Date.now() + SEARCH_WAIT_MS;
  const instsState = () => qc.getQueryState<Installations>(["installations"]);
  await until(qc, () => !!instsState() && instsState()!.status !== "pending", SEARCH_WAIT_MS);
  const s = instsState();
  if (!s?.data) {
    const reason = s?.status === "error" ? errorText(s.error) : "Installations are still loading.";
    return { query, complete: false, total: 0, repositories: [], incomplete: [{ account: null, reason }] };
  }
  const insts = orderInstallations(s.data.installations, me);
  await until(qc, () => insts.every((i) => settled(qc, i.id)), Math.max(0, deadline - Date.now()));

  const incomplete: { account: string | null; reason: string }[] = [];
  if (s.status === "error") incomplete.push({ account: null, reason: errorText(s.error) });
  const shown = new Set(insts.map((i) => String(i.account.id)));
  if (s.data.sso_partial?.some((id) => !shown.has(id))) incomplete.push({ account: null, reason: "Some organizations are hidden until the user authorizes their token for SAML SSO on GitHub." });

  const found = insts.flatMap((i) => {
    const g = groupState(qc, i.id);
    const account = i.account.login;
    if (g?.status === "error") incomplete.push({ account, reason: errorText(g.error) });
    else if (!settled(qc, i.id)) incomplete.push({ account, reason: "Still loading." });
    if (s.data!.sso_partial?.includes(String(i.account.id)) || g?.data?.pages.some((p) => p.sso_partial?.length)) incomplete.push({ account, reason: "Some repositories need SAML SSO authorization on GitHub." });
    return matching(loadedRepos(g?.data), query).map((r) => ({ repository: r.full_name, account, access: access(r.permissions), private: r.private, archived: r.archived }));
  });
  return { query, complete: !incomplete.length, total: found.length, repositories: found.slice(0, MAX_RESULTS), incomplete };
}

/** Repo links on screen now: the loaded pages of each group, cut by the search or the preview. */
export const visibleRepos = ({ qc, insts, filter, expanded }: Pick<PickerView, "qc" | "insts" | "filter" | "expanded">) =>
  insts.flatMap((i) => shownRepos(loadedRepos(qc.getQueryData(instRepos(i.id).queryKey)), filter, expanded.has(i.id)));

function open(view: PickerView, input: Record<string, unknown>) {
  const raw = input.repository;
  const name = typeof raw === "string" && REPO.test(raw.trim()) ? raw.trim().toLowerCase() : fail("repository must be owner/name.");
  const repo = visibleRepos(view).find((r) => r.full_name.toLowerCase() === name) ?? fail(`${name} is not listed on the repository screen. Find it with search_repositories first.`);
  const path = actionsPath(repo);
  view.navigate(path);
  return { repository: repo.full_name, path };
}

/** search_repositories and open_actions for the repository picker (docs/tech-plan.md §5.6). */
export const pickerTools = (view: PickerView): WebMcpTool[] => [
  {
    name: "search_repositories",
    description:
      "Searches the repository list the signed-in user sees (repositories where the gha-tomator GitHub App is installed). Sets the page's search field, waits for every account's pages and returns the matches with the user's access level. complete=false means some accounts are still loading, failed or need SAML SSO.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", minLength: 1, maxLength: 100, description: "Case-insensitive part of owner/name, for example \"acme/api\" or \"api\"." } },
      required: ["query"],
      additionalProperties: false,
    },
    outputSchema: SEARCH_OUTPUT,
    execute: (input) => search(view, input ?? {}),
  },
  {
    name: "open_actions",
    description: "Opens the Actions page (workflows and runs) of a repository currently listed on the repository screen. Use search_repositories first to list it.",
    inputSchema: {
      type: "object",
      properties: { repository: { type: "string", pattern: REPO.source, description: "owner/name of a listed repository." } },
      required: ["repository"],
      additionalProperties: false,
    },
    outputSchema: { type: "object", properties: { repository: { type: "string" }, path: { type: "string" } }, required: ["repository", "path"] },
    execute: async (input) => open(view, input ?? {}),
  },
];
