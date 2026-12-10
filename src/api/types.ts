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
