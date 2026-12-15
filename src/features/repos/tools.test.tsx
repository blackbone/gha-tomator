// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Installation, RepoItem } from "@/api/types";
import { ApiError } from "@/api/client";
import { Repos } from "./Repos";
import { matching, PREVIEW, shownRepos } from "./tools";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/features/auth/auth", () => ({ useMe: () => ({ data: { login: "bb", appSlug: "gk" } }) }));
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

type Tool = { name: string; inputSchema: unknown; execute(input: Record<string, unknown>): Promise<unknown> };
const tools = new Map<string, Tool>();
const call = (name: string, input: Record<string, unknown>) => tools.get(name)!.execute(input);

const inst = (id: number, login: string): Installation => ({ id, account: { id: id + 100, login, type: "Organization", avatar_url: "" }, repository_selection: "all", html_url: `https://github.com/${login}` });
const repo = (owner: string, name: string, i: number): RepoItem => ({
  id: i, name, owner, full_name: `${owner}/${name}`, private: false, archived: false, default_branch: "main",
  permissions: { admin: false, maintain: false, push: true, triage: true, pull: true }, pushed_at: `2026-01-${String(28 - (i % 28)).padStart(2, "0")}T00:00:00Z`,
});
// acme: 120 repos over two pages; zeta: fails
const acme = Array.from({ length: 120 }, (_, i) => repo("acme", `svc-${i}`, i));

function show({ zetaFails = false } = {}) {
  m.api.mockImplementation(async (path: string) => {
    if (path === "/api/installations") return { total: 2, installations: zetaFails ? [inst(1, "acme"), inst(2, "zeta")] : [inst(1, "acme")] };
    if (path.startsWith("/api/installations/2/")) throw new ApiError(500, { error: "boom" });
    const page = Number(new URL(path, "http://x").searchParams.get("page"));
    return { total: acme.length, repos: acme.slice((page - 1) * 100, page * 100) };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/", element: <Repos /> },
    { path: "/:o/:r/actions", element: <p>actions page</p> },
  ]);
  const view = render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return { router, view };
}

beforeEach(() => {
  m.api.mockReset();
  tools.clear();
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: {
      registerTool(t: Tool, { signal }: { signal?: AbortSignal }) {
        if (tools.has(t.name)) return Promise.reject(new DOMException(t.name, "InvalidStateError"));
        tools.set(t.name, t);
        signal?.addEventListener("abort", () => tools.get(t.name) === t && tools.delete(t.name));
        return Promise.resolve();
      },
    },
  });
});
afterEach(() => {
  cleanup();
  delete (document as { modelContext?: unknown }).modelContext;
});

describe("search rules", () => {
  it("matches owner/name case-insensitively and cuts to the preview without a search", () => {
    expect(matching(acme, "SVC-11").map((r) => r.name)).toEqual(["svc-11", "svc-110", "svc-111", "svc-112", "svc-113", "svc-114", "svc-115", "svc-116", "svc-117", "svc-118", "svc-119"]);
    expect(shownRepos(acme, "", false)).toHaveLength(PREVIEW);
    expect(shownRepos(acme, "", true)).toHaveLength(120);
  });
});

describe("picker WebMCP tools", () => {
  it("registers search_repositories and open_actions while mounted and drops them on unmount", async () => {
    const { view } = show();
    await waitFor(() => expect([...tools.keys()].sort()).toEqual(["open_actions", "search_repositories"]));
    view.unmount();
    expect(tools.size).toBe(0);
  });

  it("can be called while installations load, sets the search field and waits for every page", async () => {
    show();
    await waitFor(() => expect(tools.has("search_repositories")).toBe(true));
    const res = (await call("search_repositories", { query: " SVC-11 " })) as { complete: boolean; total: number; repositories: { repository: string; access: string }[]; incomplete: unknown[] };
    expect(res.complete).toBe(true);
    expect(res.incomplete).toEqual([]);
    expect(res.total).toBe(11);
    expect(res.repositories.map((r) => r.repository)).toContain("acme/svc-119");
    expect(res.repositories[0]!.access).toBe("write");
    expect((screen.getByLabelText("Search repositories") as HTMLInputElement).value).toBe("SVC-11");
    expect(m.api).toHaveBeenCalledWith("/api/installations/1/repos?per_page=100&page=2");
  });

  it("reports failed accounts instead of an empty result", async () => {
    show({ zetaFails: true });
    await waitFor(() => expect(tools.has("search_repositories")).toBe(true));
    const res = (await call("search_repositories", { query: "nothing-here" })) as { complete: boolean; total: number; incomplete: { account: string | null; reason: string }[] };
    expect(res.total).toBe(0);
    expect(res.complete).toBe(false);
    expect(res.incomplete.map((x) => x.account)).toEqual(["zeta"]);
  });

  it("rejects invalid arguments", async () => {
    show();
    await waitFor(() => expect(tools.size).toBe(2));
    await expect(call("search_repositories", {})).rejects.toThrow(/string/);
    await expect(call("search_repositories", { query: "   " })).rejects.toThrow(/blank/);
    await expect(call("search_repositories", { query: "x".repeat(101) })).rejects.toThrow(/100/);
    await expect(call("open_actions", { repository: "../../evil" })).rejects.toThrow(/owner\/name/);
    await expect(call("open_actions", { repository: "https://evil.example/x" })).rejects.toThrow(/owner\/name/);
  });

  it("opens only repositories whose link is on screen", async () => {
    const { router } = show();
    await screen.findByText("svc-0");
    // svc-119 is loaded on page 2 only after a search, and hidden by the preview
    await expect(call("open_actions", { repository: "acme/svc-119" })).rejects.toThrow(/not listed/);
    await expect(call("open_actions", { repository: "other/svc-0" })).rejects.toThrow(/not listed/);
    expect(router.state.location.pathname).toBe("/");

    await call("search_repositories", { query: "svc-119" });
    await expect(call("open_actions", { repository: "ACME/svc-119" })).resolves.toEqual({ repository: "acme/svc-119", path: "/acme/svc-119/actions" });
    await screen.findByText("actions page");
    expect(router.state.location.pathname).toBe("/acme/svc-119/actions");
    await waitFor(() => expect(tools.size).toBe(0));
  });

  it("follows Show all", async () => {
    show();
    await screen.findByText("svc-0");
    const r = acme[PREVIEW + 1]!;
    await expect(call("open_actions", { repository: r.full_name })).rejects.toThrow(/not listed/);
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    await screen.findByText(r.name);
    await expect(call("open_actions", { repository: r.full_name })).resolves.toMatchObject({ path: `/acme/${r.name}/actions` });
  });
});
