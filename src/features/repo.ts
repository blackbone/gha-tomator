import { useQuery } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router";
import { api, repoPath } from "@/api/client";
import type { Branch, Repo } from "@/api/types";

export function useRepoParams() {
  const { owner, repo } = useParams() as { owner: string; repo: string };
  return { owner, repo, base: repoPath(owner, repo) };
}
export function useRepo() {
  const { owner, repo, base } = useRepoParams();
  return useQuery({ queryKey: ["repo", owner, repo], queryFn: () => api<Repo>(base), staleTime: 5 * 60_000 });
}
export function useBranches() {
  const { owner, repo, base } = useRepoParams();
  return useQuery({ queryKey: ["branches", owner, repo], queryFn: () => api<Branch[]>(`${base}/branches`), staleTime: 60_000 });
}
/** Header branch selection shared by the repo screens: `?branch=`, "" = all branches. */
export function useBranchParam() {
  const [sp, setSp] = useSearchParams();
  const set = (b: string) =>
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      if (b) n.set("branch", b);
      else n.delete("branch");
      return n;
    });
  return [sp.get("branch") ?? "", set] as const;
}
