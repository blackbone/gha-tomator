// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ApiError } from "@/api/client";
import type { Run, Workflow } from "@/api/types";
import { Actions } from "./Actions";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

type Tool = { name: string; execute(input: object): Promise<unknown> };
let tools: Map<string, Tool>;
let registrations: number;

const run = (id: number): Run => ({
  id, name: "build", display_title: `Build ${id}`, run_number: id, run_attempt: 1, event: "push", status: "completed", conclusion: "success", head_branch: "main",
  head_sha: "a".repeat(40), path: ".github/workflows/build.yml", workflow_id: 1, check_suite_id: 1, created_at: "2026-12-15T00:00:00Z", run_started_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z", html_url: "", head_commit: null, referenced_workflows: [],
});

beforeEach(() => {
  tools = new Map();
  registrations = 0;
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: {
      registerTool(t: Tool, { signal }: { signal?: AbortSignal }) {
        registrations++;
        if (tools.has(t.name)) return Promise.reject(new Error(`duplicate ${t.name}`));
        tools.set(t.name, t);
        signal?.addEventListener("abort", () => tools.get(t.name) === t && tools.delete(t.name));
        return Promise.resolve();
      },
    },
  });
  m.api.mockReset();
  m.api.mockImplementation(async (path: string) => {
    if (path.endsWith("/workflows")) return { default_branch: "main", workflows: [{ id: 1, name: "build", path: ".github/workflows/build.yml", state: "active", html_url: "", dispatchable: false }] };
    if (path.endsWith("/branches")) return [{ name: "main" }];
    if (path.includes("/runs?")) return { runs: [run(7)] };
    if (path === "/api/r/o/r") return { default_branch: "main", permissions: { push: true } };
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(() => {
  cleanup();
  delete (document as { modelContext?: unknown }).modelContext;
});

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: "/:owner/:repo/actions", element: <Actions /> }, { path: "/:owner/:repo/runs/:id", element: <p>run card</p> }],
    { initialEntries: ["/o/r/actions"] },
  );
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}
const call = (name: string, input: object = {}) => act(() => tools.get(name)!.execute(input));

describe("Actions WebMCP", () => {
  it("registers its tools once while mounted and drops them on navigation", async () => {
    const router = show();
    await screen.findByText("build #7");
    expect([...tools.keys()].sort()).toEqual(["list_runs", "list_workflows", "open_run"]);
    expect(registrations).toBe(3);

    expect(await call("open_run", { run_id: 7 })).toEqual({ opened: "/o/r/runs/7" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/o/r/runs/7"));
    expect(screen.getByText("run card")).toBeTruthy();
    expect(tools.size).toBe(0);
  });

  it("list_runs filters show on screen and in the URL", async () => {
    const router = show();
    await waitFor(() => expect(tools.size).toBe(3));
    const sha = "b".repeat(40);
    const r = await call("list_runs", { workflow_id: 1, status: "failure", head_sha: sha });
    expect(r).toMatchObject({ state: "ok", filters: { workflow_id: 1, status: "failure", head_sha: sha } });
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({ workflow: "1", status: "failure", sha });
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe("failure");
    expect((screen.getByLabelText("Commit SHA") as HTMLInputElement).value).toBe(sha);
    expect(registrations).toBe(3);
  });

  it("annotates the commit SHA filter form for a manual submit", async () => {
    show();
    const input = screen.getByLabelText("Commit SHA") as HTMLInputElement;
    const form = input.form!;
    expect(form.getAttribute("toolname")).toBe("filter_runs_by_commit");
    expect(form.getAttribute("tooldescription")).toBeTruthy();
    expect(form.hasAttribute("toolautosubmit")).toBe(false);
    expect(input.name).toBe("sha");
    expect(input.getAttribute("toolparamdescription")).toBeTruthy();
  });
});

const SLEEP = "/tomator/tomator-sleep.webp";
/** Files under public/ that Vite copies into the build; keys look like `/public/tomator/tomator-sleep.webp`. */
const PUBLIC = new Set(Object.keys(import.meta.glob("/public/tomator/*.webp")).map((k) => k.replace(/^\/public/, "")));
const WF: Workflow = { id: 7, name: "Build", path: ".github/workflows/build.yml", state: "active", html_url: "https://github.com/o/r/blob/main/.github/workflows/build.yml", dispatchable: false };
const RUN: Run = {
  id: 1, name: "Build", display_title: "Build", run_number: 3, run_attempt: 1, event: "push", status: "completed", conclusion: "success",
  head_branch: "main", head_sha: "a".repeat(40), path: WF.path, workflow_id: WF.id, check_suite_id: 1, created_at: "2026-12-13T00:00:00Z",
  run_started_at: "2026-12-13T00:00:00Z", updated_at: "2026-12-13T00:01:00Z", html_url: "https://github.com/o/r/actions/runs/1", head_commit: null, referenced_workflows: [],
};

/** Serves the Actions screen's requests; `runs` answers the run list (a promise that never settles keeps it loading). */
function showRuns(at: string, runs: () => Promise<{ runs: Run[] }>) {
  m.api.mockImplementation(async (path: string) => {
    if (path.includes("/runs?")) return runs();
    if (path.endsWith("/workflows")) return { default_branch: "main", workflows: [WF] };
    if (path.endsWith("/branches")) return [{ name: "main" }, { name: "dev" }];
    return { full_name: "o/r", default_branch: "main", private: false, html_url: "https://github.com/o/r", permissions: { push: false } };
  });
  const router = createMemoryRouter([{ path: "/:owner/:repo/actions", element: <Actions /> }], { initialEntries: [at] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}
const sleeping = () => document.querySelector(`img[src="${SLEEP}"]`);
const runCalls = () => m.api.mock.calls.map(([p]) => p as string).filter((p) => p.includes("/runs?"));

describe("Actions empty run list", () => {
  it("shows the sleeping Tomator and 'No runs yet.' without filters, and no Clear filters action", async () => {
    showRuns("/o/r/actions", async () => ({ runs: [] }));
    expect(await screen.findByText("No runs yet.")).toBeTruthy();
    const img = sleeping()!;
    expect(img).toBeTruthy();
    expect(img.getAttribute("alt")).toBe("");
    expect(PUBLIC.has(SLEEP)).toBe(true);
    expect(screen.queryByText("No runs match.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("with filters says 'No runs match.' and offers exactly one Clear filters that keeps the workflow", async () => {
    const router = showRuns("/o/r/actions?workflow=7&branch=dev&event=push&status=failure&sha=abc", async () => ({ runs: [] }));
    expect(await screen.findByText("No runs match.")).toBeTruthy();
    expect(sleeping()).toBeTruthy();
    expect(screen.queryByText("No runs yet.")).toBeNull();
    const clear = screen.getAllByRole("button", { name: "Clear filters" });
    expect(clear).toHaveLength(1);

    fireEvent.click(clear[0]!);
    await waitFor(() => expect(router.state.location.search).toBe("?workflow=7"));
    expect((screen.getByRole("textbox", { name: "Commit SHA" }) as HTMLInputElement).value).toBe("");
    expect(await screen.findByText("No runs yet.")).toBeTruthy();
    expect(runCalls().at(-1)).toContain("workflow=7");
    expect(runCalls().at(-1)).not.toMatch(/branch=|event=|status=|head_sha=/);
  });

  it("keeps the toolbar Clear filters while filtered runs are listed", async () => {
    showRuns("/o/r/actions?branch=main", async () => ({ runs: [RUN] }));
    expect(await screen.findByRole("link", { name: "Build #3" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Clear filters" })).toHaveLength(1);
    expect(sleeping()).toBeNull();
    expect(screen.queryByText(/No runs/)).toBeNull();
  });

  it("shows no empty state while the run list loads", async () => {
    showRuns("/o/r/actions?branch=dev", () => new Promise(() => {}));
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(sleeping()).toBeNull();
    expect(screen.queryByText(/No runs/)).toBeNull();
    // The filter stays clearable from the toolbar while loading.
    expect(screen.getAllByRole("button", { name: "Clear filters" })).toHaveLength(1);
  });

  it("shows the error, not the empty state, when the run list fails", async () => {
    showRuns("/o/r/actions", async () => { throw new ApiError(502, { message: "GitHub is down" }); });
    await waitFor(() => expect(screen.getByText(/GitHub is down/)).toBeTruthy());
    expect(sleeping()).toBeNull();
    expect(screen.queryByText(/No runs/)).toBeNull();
  });
});
