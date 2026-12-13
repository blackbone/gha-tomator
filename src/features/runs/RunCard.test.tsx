// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ApiError } from "@/api/client";
import { runKeys, type Run, type RunDetail, type Status } from "@/api/types";
import { RunCard } from "./RunCard";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

const DETAIL = "/api/r/o/r/runs/1", RESULT = `${DETAIL}/result`;
const run = (status: Status, run_attempt: number): Run => ({
  id: 1, name: "build", display_title: "Build", run_number: 5, run_attempt, event: "workflow_dispatch", status, conclusion: status === "completed" ? "success" : null,
  head_branch: "main", head_sha: "a".repeat(40), path: ".github/workflows/build.yml", workflow_id: 9, check_suite_id: 3, created_at: "2026-12-13T00:00:00Z",
  run_started_at: "2026-12-13T00:00:00Z", updated_at: "2026-12-13T00:01:00Z", html_url: "https://github.com/o/r/actions/runs/1", head_commit: null, referenced_workflows: [],
});
const detail = (status: Status, attempt: number): RunDetail => ({ run: run(status, attempt), jobs: [], artifacts: [] });

let details: (RunDetail | Error)[];
let results: Record<number, string>;
let qc: QueryClient;

function show() {
  m.api.mockImplementation(async (path: string) => {
    if (path === RESULT) {
      const attempt = (qc.getQueryData<RunDetail>(runKeys.detail("o", "r", "1")))!.run.run_attempt;
      return { result: { version: results[attempt] } };
    }
    const next = details.length > 1 ? details.shift()! : details[0];
    if (next instanceof Error) throw next;
    return next;
  });
  qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  render(<QueryClientProvider client={qc}><RouterProvider router={createMemoryRouter([{ path: "/:owner/:repo/runs/:id", element: <RunCard /> }], { initialEntries: ["/o/r/runs/1"] })} /></QueryClientProvider>);
}
const refresh = () => act(() => qc.invalidateQueries({ queryKey: runKeys.detail("o", "r", "1") }));
const resultCalls = () => m.api.mock.calls.filter(([p]) => p === RESULT).length;

// A block body: a returned function would run as a cleanup hook, i.e. call the mock after every test.
beforeEach(() => {
  m.api.mockReset();
});
afterEach(cleanup);

describe("RunCard", () => {
  it("polls the run in patch mode under the repo/run key", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0" };
    show();
    await screen.findByText("1.0.0");
    expect(m.api).toHaveBeenCalledWith(DETAIL, { patch: true });
  });

  it("completed → queued → completed shows the new attempt's result, never the old one", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0", 2: "2.0.0" };
    show();
    await screen.findByText("1.0.0");

    details = [detail("queued", 2)];
    await refresh();
    await screen.findByText("after completion");
    expect(screen.queryByText("1.0.0")).toBeNull();
    expect(screen.getByText(/attempt 2/)).toBeTruthy();

    details = [detail("completed", 2)];
    await refresh();
    await screen.findByText("2.0.0");
    expect(screen.queryByText("1.0.0")).toBeNull();
    expect(resultCalls()).toBe(2);
  });

  it("fetches the result of an attempt once", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0" };
    show();
    await screen.findByText("1.0.0");
    await refresh();
    await refresh();
    expect(resultCalls()).toBe(1);
  });

  it("keeps the card on the last data when a refresh fails, marked stale", async () => {
    details = [detail("in_progress", 1)];
    show();
    await screen.findByRole("heading", { name: /Build/ });
    details = [new ApiError(502, { message: "bad gateway" })];
    await refresh();
    await screen.findByText(/stale/);
    expect(screen.getByRole("heading", { name: /Build/ })).toBeTruthy();
  });

  it("retries the result after a network error (back online)", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0" };
    let failed = false;
    show();
    const base = m.api.getMockImplementation()!;
    m.api.mockImplementation(async (path: string, init?: unknown) => {
      if (path === RESULT && !failed) {
        failed = true;
        throw new TypeError("Failed to fetch");
      }
      return base(path, init);
    });
    await screen.findByText("1.0.0");
    expect(resultCalls()).toBe(2);
  });

  it("does not retry a 4xx result answer", async () => {
    details = [detail("completed", 1)];
    show();
    m.api.mockImplementation(async (path: string) => {
      if (path === RESULT) throw new ApiError(403, { message: "nope" });
      return details[0];
    });
    await screen.findByText(/Forbidden/);
    expect(resultCalls()).toBe(1);
  });
});
