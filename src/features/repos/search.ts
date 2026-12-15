import type { InfiniteData, QueryState } from "@tanstack/react-query";
import type { RepoItem } from "@/api/types";
import type { RepoPage } from "./tools";

export type ReposData = InfiniteData<RepoPage, number>;

/** Repos already loaded across pages. */
export const loaded = (pages: readonly RepoPage[]) => pages.reduce((n, p) => n + p.repos.length, 0);

/** Case-insensitive substring match on `owner/name`; `filter` is already trimmed and lowercased. */
export const matches = (r: RepoItem, filter: string) => r.full_name.toLowerCase().includes(filter);

/**
 * Spec §6.0 p.4: a nonblank search found nothing, and that answer is final. Every installation's list
 * loaded every page successfully with no partial SAML SSO access, so a missing match is not a missing page.
 */
export function noMatches(states: readonly (QueryState<ReposData> | undefined)[], filter: string) {
  if (!filter || !states.length) return false;
  return states.every((s) => {
    const pages = s?.status === "success" ? s.data?.pages : undefined;
    if (!pages?.length || loaded(pages) < pages[0]!.total || pages.some((p) => p.sso_partial?.length)) return false;
    return !pages.some((p) => p.repos.some((r) => matches(r, filter)));
  });
}
