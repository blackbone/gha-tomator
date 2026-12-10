import type { Installation, RepoItem } from "@/api/types";

/** Groups: the signed-in user's own account first, then other accounts alphabetically. */
export const orderInstallations = (insts: readonly Installation[], me: string) =>
  [...insts].sort((a, b) => Number(b.account.login === me) - Number(a.account.login === me) || a.account.login.localeCompare(b.account.login));

/** Within a group: active repos before archived ones, each by most recent push. */
export const orderRepos = (repos: readonly RepoItem[]) =>
  [...repos].sort((a, b) => Number(a.archived) - Number(b.archived) || Date.parse(b.pushed_at) - Date.parse(a.pushed_at));
