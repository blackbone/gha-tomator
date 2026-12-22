export type Perms = { admin: boolean; maintain?: boolean; push: boolean; triage?: boolean; pull: boolean };
export type Me = { login: string; id: number; name: string | null; avatar_url: string; appSlug: string | null };
export type Installation = { id: number; account: { id: number; login: string; type: "User" | "Organization"; avatar_url: string }; repository_selection: string; html_url: string };
export type RepoItem = { id: number; name: string; full_name: string; owner: string; private: boolean; permissions: Perms; default_branch: string; pushed_at: string | null; archived: boolean };
export type Repo = { full_name: string; default_branch: string; permissions?: Perms; private: boolean; html_url: string };
export type Branch = { name: string; sha: string; protected: boolean };
export type Commit = { sha: string; message: string; author: string; date: string; html_url: string };
export type Status = "queued" | "in_progress" | "completed" | "waiting" | "requested" | "pending";
export type Run = {
  id: number; name: string; display_title: string; run_number: number; run_attempt: number; event: string; status: Status; conclusion: string | null;
  head_branch: string; head_sha: string; path: string; workflow_id: number; check_suite_id: number; created_at: string; run_started_at: string; updated_at: string; html_url: string;
  actor?: string; triggering_actor?: string; head_commit: { message: string; author: string } | null; referenced_workflows: { path: string; sha: string; ref?: string }[];
};
export type Step = { number: number; name: string; status: Status; conclusion: string | null; started_at: string | null; completed_at: string | null };
export type Job = { id: number; name: string; status: Status; conclusion: string | null; started_at: string | null; completed_at: string | null; html_url: string; workflow_sha: string | null; runner_name: string | null; labels: string[]; steps: Step[] };
export type Artifact = { id: number; name: string; size_in_bytes: number; expired: boolean; expires_at: string; created_at: string };
export type RunDetail = { run: Run; jobs: Job[]; artifacts: Artifact[] };
export type Workflow = { id: number; name: string; path: string; state: string; html_url: string; dispatchable: boolean };

/**
 * Cache keys for one run (tech-plan §4, §7). GitHub keeps `id` across re-runs and bumps `run_attempt`,
 * so the result query is keyed by owner/repo/id/attempt. Artifacts come with the run (all attempts' artifacts in one
 * list) and are narrowed to the current attempt with `ofAttempt`: completed → queued → completed never shows the
 * previous attempt's result or artifacts. Keys live only in the
 * per-tab TanStack cache (no shared or persisted cache); the ETag store in client.ts is keyed by request path.
 */
export const runKeys = {
  /** RunDetail of the latest attempt; polled, revalidated with the composite ETag. */
  detail: (owner: string, repo: string, id: number | string) => ["run", owner, repo, String(id)] as const,
  /** result.json of one attempt; fetched once after that attempt completes. */
  result: (owner: string, repo: string, id: number | string, attempt: number) => ["run-result", owner, repo, String(id), attempt] as const,
};

/**
 * Whether an artifact belongs to the run's current attempt: GitHub resets `run_started_at` on a re-run, and every
 * artifact of the attempt is created after it. Unparsable times count as "not of this attempt".
 */
export const ofAttempt = (a: Pick<Artifact, "created_at">, runStartedAt: string) => Date.parse(a.created_at) >= Date.parse(runStartedAt);

/**
 * Opt-in request header for `GET /runs/:id`, sent only together with `If-None-Match` when the client holds
 * the body that ETag belongs to. The Worker then answers a mixed 200/304 with a `RunDetailPatch`: parts that
 * GitHub answered 304 are left out instead of refetched. Without the header the reply stays a full RunDetail.
 * The composite ETag keeps its format (etag.ts): one upstream ETag per part, in the order run, jobs, artifacts.
 */
export const PATCH_HEADER = "X-Gk-Patch";
/** A missing key means "unchanged since the ETag you sent": merge it over the cached RunDetail. */
export type RunDetailPatch = Partial<RunDetail>;

/** Action catalog search hit and `uses` details (worker/routes/actions.ts). */
export type ActionHit = { repo: string; name: string; description: string; verified: boolean; stars: number | null; url: string };
export type ActionInput = { key: string; required: boolean; default?: string; description?: string };
export type ActionInfo = { repo: string; path: string; ref: string; version: string; tags: string[]; name?: string; description?: string; inputs: ActionInput[] };
/** Source text of an external `uses` (worker `GET /api/uses`): a reusable workflow file or an action's metadata file. */
export type UsesSource = { kind: "workflow" | "action"; path: string; ref: string; text: string };
