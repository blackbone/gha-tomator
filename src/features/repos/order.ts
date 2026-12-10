import type { Installation, RepoItem } from "@/api/types";

/** Groups: the signed-in user's own account first, then other accounts alphabetically. */
export const orderInstallations = (insts: readonly Installation[], me: string) =>
  [...insts].sort((a, b) => Number(b.account.login === me) - Number(a.account.login === me) || a.account.login.localeCompare(b.account.login));

const newer = (a: string | null, b: string | null) => ((a ?? "") > (b ?? "") ? -1 : (a ?? "") < (b ?? "") ? 1 : 0);

/** Within a group: active repos before archived ones, each by most recent push (never-pushed last). */
// GitHub sends `pushed_at` as ISO-8601 UTC, so string order is time order.
export const orderRepos = (repos: readonly RepoItem[]) => [...repos].sort((a, b) => Number(a.archived) - Number(b.archived) || newer(a.pushed_at, b.pushed_at));
