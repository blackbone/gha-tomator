import type { InfiniteData, QueryState } from "@tanstack/react-query";
import { loaded, matches, type RepoPage } from "./tools";

export type ReposData = InfiniteData<RepoPage, number>;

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
