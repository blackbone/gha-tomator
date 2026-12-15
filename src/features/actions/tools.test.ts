import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/api/client";
import type { Run, Workflow } from "@/api/types";
import { actionsTools, runsParams, type ActionsToolContext, type RunFilters } from "./tools";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));

const wf = (id: number, name: string, state = "active", dispatchable = false): Workflow => ({ id, name, path: `.github/workflows/${name}.yml`, state, html_url: "", dispatchable });
const WORKFLOWS = [wf(2, "deploy", "active", true), wf(1, "build"), wf(3, "old", "disabled_manually")];
const run = (id: number): Run => ({
  id, name: "build", display_title: `Build ${id}`, run_number: id, run_attempt: 1, event: "push", status: "completed", conclusion: "success", head_branch: "main",
  head_sha: "a".repeat(40), path: ".github/workflows/build.yml", workflow_id: 1, check_suite_id: 1, created_at: "", run_started_at: "2026-12-15T00:00:00Z",
  updated_at: "", html_url: "", actor: "octo", head_commit: null, referenced_workflows: [],
});
const NONE: RunFilters = { workflow: "", branch: "", event: "", status: "", sha: "" };

let ctx: ActionsToolContext;
let runsReply: () => unknown;
const tool = (name: string) => actionsTools(ctx).find((t) => t.name === name)!;
const call = (name: string, input: Record<string, unknown> = {}) => tool(name).execute(input);
const runCalls = () => m.api.mock.calls.map(([p]) => p as string).filter((p) => p.includes("/runs?"));

beforeEach(() => {
  m.api.mockReset();
  runsReply = () => ({ runs: [run(7)] });
  m.api.mockImplementation(async (path: string) => {
    if (path.endsWith("/workflows")) return { default_branch: "main", workflows: WORKFLOWS };
    if (path.includes("/runs?")) return runsReply();
    throw new Error(`unexpected ${path}`);
  });
  ctx = { qc: new QueryClient(), owner: "o", repo: "r", base: "/api/r/o/r", filters: NONE, branches: ["main", "dev"], apply: vi.fn(), open: vi.fn() };
});

describe("actionsTools", () => {
  it("declares closed object schemas with unique names", () => {
    const tools = actionsTools(ctx);
    expect(tools.map((t) => t.name)).toEqual(["list_workflows", "list_runs", "open_run"]);
    for (const t of tools) expect(t.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
  });

  it("list_workflows returns active workflows by name and marks the selected one", async () => {
    ctx.filters = { ...NONE, workflow: "2" };
    expect(await call("list_workflows")).toEqual({
      state: "ok",
      workflows: [
        { id: 1, name: "build", path: ".github/workflows/build.yml", dispatchable: false, selected: false },
        { id: 2, name: "deploy", path: ".github/workflows/deploy.yml", dispatchable: true, selected: true },
      ],
    });
  });

  it("list_workflows tells an error apart from an empty list", async () => {
    m.api.mockRejectedValue(new ApiError(404, {}));
    expect(await call("list_workflows")).toEqual({ state: "error", error: expect.stringContaining("Not found") });
    m.api.mockResolvedValue({ default_branch: "main", workflows: [] });
    ctx.qc = new QueryClient();
    expect(await call("list_workflows")).toEqual({ state: "ok", workflows: [] });
  });

  it("list_workflows reuses the screen's cached query", async () => {
    await call("list_workflows");
    await call("list_workflows");
    expect(m.api).toHaveBeenCalledTimes(1);
  });

  it("list_runs without arguments lists the current filters' runs and leaves the screen alone", async () => {
    ctx.filters = { ...NONE, workflow: "1", branch: "main" };
    const r = (await call("list_runs")) as { state: string; filters: unknown; runs: { id: number; url: string }[] };
    expect(r.state).toBe("ok");
    expect(r.filters).toEqual({ workflow_id: 1, branch: "main", event: "", status: "", head_sha: "" });
    expect(r.runs).toEqual([expect.objectContaining({ id: 7, title: "Build 7", workflow: "build", url: "/o/r/runs/7", actor: "octo" })]);
    expect(runCalls()).toEqual([`/api/r/o/r/runs?${runsParams(ctx.filters, WORKFLOWS.slice(0, 2))}`]);
    expect(ctx.apply).not.toHaveBeenCalled();
  });

  it("list_runs applies new filters to the screen, keeps omitted ones and clears empty ones", async () => {
    ctx.filters = { ...NONE, branch: "main", event: "push" };
    const sha = "b".repeat(40);
    await call("list_runs", { workflow_id: 2, event: "", status: "failure", head_sha: sha });
    expect(ctx.apply).toHaveBeenCalledWith({ workflow: "2", branch: "main", event: "", status: "failure", sha });
    expect(runCalls()).toEqual([`/api/r/o/r/runs?per_page=30&workflow=2&branch=main&head_sha=${sha}&status=failure`]);
    ctx.filters = { ...NONE, workflow: "2" };
    await call("list_runs", { workflow_id: null });
    expect(ctx.apply).toHaveBeenLastCalledWith(NONE);
  });

  it("list_runs reports a load error with the filters in effect", async () => {
    runsReply = () => { throw new ApiError(429, {}, 30); };
    expect(await call("list_runs")).toEqual({ state: "error", filters: { workflow_id: null, branch: "", event: "", status: "", head_sha: "" }, error: "Rate limited, retry in 30 s." });
    runsReply = () => ({ runs: [] });
    ctx.qc = new QueryClient();
    expect(await call("list_runs")).toMatchObject({ state: "ok", runs: [] });
  });

  it.each([
    [{ workflow_id: 3 }, /not an active workflow/],
    [{ workflow_id: 99 }, /not an active workflow/],
    [{ workflow_id: "1" }, /workflow_id/],
    [{ workflow_id: 1.5 }, /workflow_id/],
    [{ branch: "nope" }, /Unknown branch/],
    [{ branch: "a b" }, /branch must be/],
    [{ branch: 1 }, /branch must be/],
    [{ event: "fork" }, /event must be/],
    [{ status: "done" }, /status must be/],
    [{ head_sha: "xyz1234" }, /head_sha must be/],
    [{ head_sha: "abc" }, /head_sha must be/],
    [{ page: 2 }, /Unknown argument/],
  ])("list_runs rejects %j without touching the screen", async (input, error) => {
    await expect(call("list_runs", input)).rejects.toThrow(error);
    expect(ctx.apply).not.toHaveBeenCalled();
    expect(runCalls()).toEqual([]);
  });

  it("list_runs accepts any valid branch name before branches load", async () => {
    ctx.branches = undefined;
    await call("list_runs", { branch: "feature/x" });
    expect(ctx.apply).toHaveBeenCalledWith({ ...NONE, branch: "feature/x" });
  });

  it("open_run navigates only to a listed run", async () => {
    await expect(call("open_run", { run_id: 7 })).rejects.toThrow(/not loaded/);
    ctx.runs = [run(7)];
    await expect(call("open_run", { run_id: 8 })).rejects.toThrow(/not in the listed runs/);
    await expect(call("open_run", { run_id: "7" })).rejects.toThrow(/run_id must be/);
    await expect(call("open_run", {})).rejects.toThrow(/run_id must be/);
    await expect(call("open_run", { run_id: 7, x: 1 })).rejects.toThrow(/Unknown argument/);
    expect(ctx.open).not.toHaveBeenCalled();
    expect(await call("open_run", { run_id: 7 })).toEqual({ opened: "/o/r/runs/7" });
    expect(ctx.open).toHaveBeenCalledWith(7);
  });
});
