import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { api, errorText } from "@/api/client";
import type { Run, Workflow } from "@/api/types";
import { every } from "@/lib/poll";
import type { WebMcpTool } from "@/lib/webmcp";

/** Run list refresh interval, seconds (tech-plan §7). */
export const POLL = 20;
export const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release"];
export const STATUSES = ["queued", "in_progress", "completed", "success", "failure", "cancelled", "skipped"];

/** The Actions screen's run filters as they sit in the URL; "" = not set. `workflow` is a workflow id. */
export type RunFilters = { workflow: string; branch: string; event: string; status: string; sha: string };

type Workflows = { default_branch: string; workflows: Workflow[] };

export const workflowsQuery = (owner: string, repo: string, base: string) =>
  queryOptions({ queryKey: ["workflows", owner, repo], queryFn: () => api<Workflows>(`${base}/workflows`), staleTime: 60_000 });

/** `qs` comes from runsParams, so the screen and the tools share one cache entry per filter set. */
export const runsQuery = (owner: string, repo: string, base: string, qs: string) =>
  queryOptions({ queryKey: ["runs", owner, repo, qs], queryFn: () => api<{ runs: Run[] }>(`${base}/runs?${qs}`), refetchInterval: every(POLL * 1000) });

/** Active workflows by name: the left column of the screen. */
export const activeWorkflows = (data?: Workflows) => (data?.workflows ?? []).filter((w) => w.state === "active").sort((a, b) => a.name.localeCompare(b.name));

/** Query string of the run list. A workflow id that is not an active workflow is ignored, as on screen. */
export function runsParams(f: RunFilters, workflows: Workflow[]) {
  const sel = workflows.find((w) => String(w.id) === f.workflow);
  return new URLSearchParams({
    per_page: "30",
    ...(sel && { workflow: String(sel.id) }),
    ...(f.branch && { branch: f.branch }),
    ...(f.sha && { head_sha: f.sha }),
    ...(f.event && { event: f.event }),
    ...(f.status && { status: f.status }),
  });
}

/** What the tools need from the mounted Actions screen; rebuilt on each render so execute sees current state. */
export interface ActionsToolContext {
  qc: QueryClient;
  owner: string;
  repo: string;
  base: string;
  filters: RunFilters;
  /** Branch names, once loaded: the branch filter's options. */
  branches?: string[];
  /** The run list on screen, once loaded: the only targets open_run accepts. */
  runs?: Run[];
  /** Puts the filters into the URL, as the filter controls do. */
  apply(filters: RunFilters): void;
  /** Navigates to the run card. */
  open(id: number): void;
}

const SHA = /^[0-9a-f]{7,40}$/i;
// A git branch name: no whitespace, control characters or the characters git forbids in refs.
const BRANCH = /^(?!\/|.*(?:\.\.|\/\/|@\{|\/$|\.lock$|\.$))[^\s\x00-\x1f\x7f~^:?*[\\]{1,255}$/;

const state = { type: "string", enum: ["ok", "error"], description: "error: the list could not be loaded (see error); ok with an empty list means there are none." };
const objectOf = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const LIST_WORKFLOWS = {
  name: "list_workflows",
  description: "Lists the active workflows of the repository open on the Actions screen, with their ids, file paths and whether they can be run manually (workflow_dispatch).",
  inputSchema: objectOf({}),
  outputSchema: objectOf(
    {
      state,
      error: { type: "string" },
      workflows: { type: "array", items: objectOf({ id: { type: "integer" }, name: { type: "string" }, path: { type: "string" }, dispatchable: { type: "boolean" }, selected: { type: "boolean" } }) },
    },
    ["state"],
  ),
};

const LIST_RUNS = {
  name: "list_runs",
  description:
    "Lists the newest 30 runs on the Actions screen, newest first. Optional filters update the screen's filters; an omitted filter keeps its current value and an empty string (null for workflow_id) clears it. Returns the filters in effect.",
  inputSchema: objectOf({
    workflow_id: { type: ["integer", "null"], description: "Id of a workflow from list_workflows; null for all workflows." },
    branch: { type: "string", maxLength: 255, description: "Head branch name." },
    event: { type: "string", enum: ["", ...EVENTS], description: "Triggering event." },
    status: { type: "string", enum: ["", ...STATUSES], description: "Run status or conclusion." },
    head_sha: { type: "string", pattern: "^([0-9a-fA-F]{7,40})?$", description: "Head commit SHA." },
  }),
  outputSchema: objectOf(
    {
      state,
      error: { type: "string" },
      filters: objectOf({ workflow_id: { type: ["integer", "null"] }, branch: { type: "string" }, event: { type: "string" }, status: { type: "string" }, head_sha: { type: "string" } }),
      runs: {
        type: "array",
        items: objectOf({
          id: { type: "integer" }, run_number: { type: "integer" }, title: { type: "string" }, workflow: { type: "string" }, event: { type: "string" },
          status: { type: "string" }, conclusion: { type: ["string", "null"] }, branch: { type: "string" }, head_sha: { type: "string" },
          actor: { type: "string" }, started_at: { type: "string" }, url: { type: "string" },
        }),
      },
    },
    ["state"],
  ),
};

const OPEN_RUN = {
  name: "open_run",
  description: "Opens the run card of a run listed by list_runs on the current screen.",
  inputSchema: objectOf({ run_id: { type: "integer", minimum: 1, description: "id of a run returned by list_runs." } }, ["run_id"]),
  outputSchema: objectOf({ opened: { type: "string" } }, ["opened"]),
};

function onlyKeys(input: Record<string, unknown>, keys: string[]) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new Error("Arguments must be an object.");
  const extra = Object.keys(input).filter((k) => !keys.includes(k));
  if (extra.length) throw new Error(`Unknown argument(s): ${extra.join(", ")}.`);
}

function text(input: Record<string, unknown>, key: string, ok: (v: string) => boolean, hint: string) {
  const v = input[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || (v !== "" && !ok(v))) throw new Error(`${key} must be ${hint}.`);
  return v;
}

/** list_workflows, list_runs and open_run for the mounted Actions screen (docs/tech-plan.md §5.6). */
export function actionsTools(ctx: ActionsToolContext): WebMcpTool[] {
  const { qc, owner, repo, base } = ctx;
  const loadWorkflows = () => qc.fetchQuery(workflowsQuery(owner, repo, base)).then(activeWorkflows);

  return [
    {
      ...LIST_WORKFLOWS,
      async execute(input) {
        onlyKeys(input, []);
        try {
          const list = await loadWorkflows();
          return { state: "ok", workflows: list.map((w) => ({ id: w.id, name: w.name, path: w.path, dispatchable: w.dispatchable, selected: String(w.id) === ctx.filters.workflow })) };
        } catch (e) {
          return { state: "error", error: errorText(e) };
        }
      },
    },
    {
      ...LIST_RUNS,
      async execute(input) {
        onlyKeys(input, Object.keys(LIST_RUNS.inputSchema.properties));
        const wid = input.workflow_id;
        if (wid !== undefined && wid !== null && !(Number.isSafeInteger(wid) && (wid as number) > 0)) throw new Error("workflow_id must be a workflow id from list_workflows or null.");
        const branch = text(input, "branch", (v) => BRANCH.test(v), "a branch name");
        if (branch && ctx.branches && !ctx.branches.includes(branch)) throw new Error(`Unknown branch ${branch}.`);
        const event = text(input, "event", (v) => EVENTS.includes(v), `one of ${EVENTS.join(", ")}`);
        const status = text(input, "status", (v) => STATUSES.includes(v), `one of ${STATUSES.join(", ")}`);
        const sha = text(input, "head_sha", (v) => SHA.test(v), "a commit SHA of 7 to 40 hex digits");

        let list;
        try {
          list = await loadWorkflows();
        } catch (e) {
          return { state: "error", error: errorText(e) };
        }
        if (typeof wid === "number" && !list.some((w) => w.id === wid)) throw new Error(`Workflow ${wid} is not an active workflow; call list_workflows.`);

        const cur = ctx.filters;
        const next: RunFilters = {
          workflow: wid === undefined ? cur.workflow : wid === null ? "" : String(wid),
          branch: branch ?? cur.branch,
          event: event ?? cur.event,
          status: status ?? cur.status,
          sha: sha ?? cur.sha,
        };
        if ((Object.keys(next) as (keyof RunFilters)[]).some((k) => next[k] !== cur[k])) ctx.apply(next);

        const sel = list.find((w) => String(w.id) === next.workflow);
        const filters = { workflow_id: sel?.id ?? null, branch: next.branch, event: next.event, status: next.status, head_sha: next.sha };
        try {
          // Same key as the screen's query: an in-flight request is shared, a fresh result comes from the cache.
          const { runs } = await qc.fetchQuery({ ...runsQuery(owner, repo, base, runsParams(next, list).toString()), staleTime: POLL * 1000 });
          return {
            state: "ok",
            filters,
            runs: runs.map((r) => ({
              id: r.id, run_number: r.run_number, title: r.display_title, workflow: r.name, event: r.event, status: r.status, conclusion: r.conclusion,
              branch: r.head_branch, head_sha: r.head_sha, actor: r.actor ?? "", started_at: r.run_started_at, url: `/${owner}/${repo}/runs/${r.id}`,
            })),
          };
        } catch (e) {
          return { state: "error", filters, error: errorText(e) };
        }
      },
    },
    {
      ...OPEN_RUN,
      async execute(input) {
        onlyKeys(input, ["run_id"]);
        const id = input.run_id;
        if (!Number.isSafeInteger(id) || (id as number) < 1) throw new Error("run_id must be a run id from list_runs.");
        if (!ctx.runs) throw new Error("The run list is not loaded yet; call list_runs first.");
        if (!ctx.runs.some((r) => r.id === id)) throw new Error(`Run ${id} is not in the listed runs; call list_runs.`);
        ctx.open(id as number);
        return { opened: `/${owner}/${repo}/runs/${id}` };
      },
    },
  ];
}
