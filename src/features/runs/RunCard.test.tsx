// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ApiError } from "@/api/client";
import { runKeys, type Artifact, type Run, type RunDetail, type Status } from "@/api/types";
import { RunCard } from "./RunCard";

const m = vi.hoisted(() => ({ api: vi.fn(), every: vi.fn(), fast: false }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
// `fast`: poll every ms/1000 instead of ms, so interval polling runs within a test.
vi.mock("@/lib/poll", async (orig) => {
  const o = await orig<typeof import("@/lib/poll")>();
  m.every.mockImplementation((ms: number) => (m.fast ? () => ms / 1000 : o.every(ms)));
  return { ...o, every: m.every };
});
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

const DETAIL = "/api/r/o/r/runs/1", RESULT = `${DETAIL}/result`;
/** Attempt n starts at hour n; its `result` artifact (if it uploads one) is created half an hour later. */
const started = (attempt: number) => `2026-12-13T0${attempt}:00:00Z`;
const run = (status: Status, run_attempt: number): Run => ({
  id: 1, name: "build", display_title: "Build", run_number: 5, run_attempt, event: "workflow_dispatch", status, conclusion: status === "completed" ? "success" : null,
  head_branch: "main", head_sha: "a".repeat(40), path: ".github/workflows/build.yml", workflow_id: 9, check_suite_id: 3, created_at: started(1),
  run_started_at: started(run_attempt), updated_at: started(run_attempt), html_url: "https://github.com/o/r/actions/runs/1", head_commit: null, referenced_workflows: [],
});
const artifact = (attempt: number): Artifact => ({ id: attempt, name: "result", size_in_bytes: 1, expired: false, expires_at: "2027-03-13T00:00:00Z", created_at: `2026-12-13T0${attempt}:30:00Z` });
/** Like GitHub: the run's artifact list holds every attempt's artifacts; `uploaded` are the attempts that uploaded `result`. */
const detail = (status: Status, attempt: number, uploaded: number[] = status === "completed" ? [attempt] : []): RunDetail => ({ run: run(status, attempt), jobs: [], artifacts: uploaded.map(artifact) });

let details: (RunDetail | Error)[];
let results: Record<number, string>;
let qc: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;

function show() {
  m.api.mockImplementation(async (path: string) => {
    if (path.startsWith(RESULT)) {
      // Like the Worker: only an artifact created at or after `since` (the attempt's start) counts.
      const since = new URL(path, "http://x").searchParams.get("since")!;
      const attempt = Object.keys(results).map(Number).find((a) => started(a) === since);
      return { result: attempt ? { version: results[attempt] } : null };
    }
    const next = details.length > 1 ? details.shift()! : details[0];
    if (next instanceof Error) throw next;
    return next;
  });
  qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  router = createMemoryRouter([{ path: "/:owner/:repo/runs/:id", element: <RunCard /> }, { path: "/", element: <p>home</p> }], { initialEntries: ["/o/r/runs/1"] });
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}
const refresh = () => act(() => qc.invalidateQueries({ queryKey: runKeys.detail("o", "r", "1") }));
const resultCalls = () => m.api.mock.calls.filter(([p]) => p.startsWith(RESULT)).length;
/** Retries back off from 1 s. */
const slow = { timeout: 3000 };

// A block body: a returned function would run as a cleanup hook, i.e. call the mock after every test.
beforeEach(() => {
  m.api.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  m.fast = false;
  hide(false);
});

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
    expect(m.api).toHaveBeenLastCalledWith(`${RESULT}?since=${encodeURIComponent(started(2))}`);
  });

  it("a re-run that uploads no result shows none, not the previous attempt's, and lists only its own artifacts", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0" };
    show();
    await screen.findByText("1.0.0");
    expect(screen.getByRole("link", { name: "result" })).toBeTruthy();

    details = [detail("in_progress", 2, [1])];
    await refresh();
    await screen.findByText("None yet. They appear when the run uploads them.");
    expect(screen.queryByRole("link", { name: "result" })).toBeNull();

    details = [detail("completed", 2, [1])];
    await refresh();
    await screen.findByText("no result artifact");
    expect(screen.queryByText("1.0.0")).toBeNull();
    expect(screen.getByText("No artifacts.")).toBeTruthy();
    expect(resultCalls()).toBe(1);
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

  it("replaces the card with the error when the run is gone (404), without retrying or polling it", async () => {
    details = [detail("in_progress", 1)];
    show();
    await screen.findByRole("heading", { name: /Build/ });
    details = [new ApiError(404, { message: "Not Found" })];
    await refresh();
    await screen.findByText(/Not found/);
    expect(screen.queryByRole("heading", { name: /Build/ })).toBeNull();
    expect(m.api.mock.calls.filter(([p]) => p === DETAIL)).toHaveLength(2);
  });

  it("retries the result after a network error (back online)", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0" };
    let failed = false;
    show();
    const base = m.api.getMockImplementation()!;
    m.api.mockImplementation(async (path: string, init?: unknown) => {
      if (path.startsWith(RESULT) && !failed) {
        failed = true;
        throw new TypeError("Failed to fetch");
      }
      return base(path, init);
    });
    await screen.findByText("1.0.0", {}, slow);
    expect(resultCalls()).toBe(2);
  });

  it("retries a rate-limited result after its Retry-After", async () => {
    details = [detail("completed", 1)];
    results = { 1: "1.0.0" };
    let limited = false;
    show();
    const base = m.api.getMockImplementation()!;
    m.api.mockImplementation(async (path: string, init?: unknown) => {
      if (path.startsWith(RESULT) && !limited) {
        limited = true;
        throw new ApiError(429, { message: "rate limited" }, 0.01);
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
      if (path.startsWith(RESULT)) throw new ApiError(403, { message: "nope" });
      return details[0];
    });
    await screen.findByText(/Forbidden/);
    expect(resultCalls()).toBe(1);
  });
});

const icon = () => document.querySelector("link[rel~='icon']")?.getAttribute("href") ?? "";
const icons = import.meta.glob<string>("/src/assets/favicon/*.svg", { query: "?url", import: "default", eager: true });
const url = (name: string) => icons[`/src/assets/favicon/${name}.svg`];
const iconIs = (name: string) => waitFor(() => expect(icon()).toBe(url(name)));
const ended = (conclusion: string): RunDetail => ({ ...detail("completed", 1, []), run: { ...run("completed", 1), conclusion } });
const detailCalls = () => m.api.mock.calls.filter(([p]) => p === DETAIL).length;
function hide(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  focusManager.setFocused(hidden ? false : undefined);
}
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

describe("RunCard favicon", () => {
  it("follows the run: clock, spinner, check; cross for failure and timeout; Tomator for other conclusions", async () => {
    details = [detail("queued", 1)];
    show();
    await iconIs("queued");
    for (const [d, name] of [[detail("waiting", 1), "queued"], [detail("in_progress", 1), "running-spin"], [detail("completed", 1, []), "success"], [ended("failure"), "failure"], [ended("timed_out"), "failure"], [ended("cancelled"), "tomator"], [ended("skipped"), "tomator"]] as const) {
      details = [d];
      await refresh();
      await iconIs(name);
    }
  });

  it("keeps a static running symbol when motion is reduced", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    details = [detail("in_progress", 1)];
    show();
    await iconIs("running");
  });

  it("keeps the icon on a transient error and resets it when the run becomes unavailable", async () => {
    details = [detail("in_progress", 1)];
    show();
    await iconIs("running-spin");
    details = [new ApiError(502, { message: "bad gateway" })];
    await refresh();
    await screen.findByText(/stale/);
    expect(icon()).toBe(url("running-spin"));
    details = [new ApiError(404, { message: "Not Found" })];
    await refresh();
    await iconIs("tomator");
  });

  it("resets while a different run loads and on navigation away", async () => {
    details = [detail("completed", 1, [])];
    show();
    await iconIs("success");
    const base = m.api.getMockImplementation()!;
    m.api.mockImplementation((path: string, init?: unknown) => (path.endsWith("/runs/2") ? new Promise(() => {}) : base(path, init)));
    await act(() => router.navigate("/o/r/runs/2"));
    await screen.findByText("Loading…");
    expect(icon()).toBe(url("tomator"));
    await act(() => router.navigate("/o/r/runs/1"));
    await iconIs("success");
    await act(() => router.navigate("/"));
    await screen.findByText("home");
    expect(icon()).toBe(url("tomator"));
  });

  it("polls every 7 s visible and 30 s hidden, through the one detail query, which also updates a background tab", async () => {
    m.fast = true;
    details = [detail("queued", 1)];
    show();
    await iconIs("queued");
    await waitFor(() => expect(m.every).toHaveBeenLastCalledWith(7000));

    hide(true);
    details = [detail("in_progress", 1)];
    await iconIs("running-spin");
    await waitFor(() => expect(m.every).toHaveBeenLastCalledWith(30000));
    details = [detail("completed", 1, [])];
    await iconIs("success");
    expect(qc.getQueryCache().getAll().filter((q) => q.queryKey[0] === runKeys.detail("o", "r", "1")[0] && q.getObserversCount())).toHaveLength(1);

    // Stops after completion.
    const n = detailCalls();
    await wait(100);
    expect(detailCalls()).toBe(n);
  });
});
