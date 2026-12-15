// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Installation, RepoItem } from "@/api/types";
import { Repos } from "./Repos";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/features/auth/auth", () => ({ useMe: () => ({ data: { login: "bb", appSlug: "gk" } }) }));
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

const BANNER = /Some organizations are hidden until you authorize/;
const org: Installation = { id: 1, account: { id: 2, login: "acme", type: "Organization", avatar_url: "" }, repository_selection: "all", html_url: "https://github.com/acme" };

function show(sso_partial?: string[]) {
  m.api.mockImplementation(async (path: string) =>
    path === "/api/installations" ? { total: 1, installations: [org], sso_partial } : { total: 0, repos: [] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><RouterProvider router={createMemoryRouter([{ path: "/", element: <Repos /> }])} /></QueryClientProvider>);
}

beforeEach(() => {
  m.api.mockReset();
  // LastRun waits for rows to scroll into view; keep it idle
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Repos SAML SSO", () => {
  it("warns about orgs the installations list hid", async () => {
    show(["99"]);
    expect(await screen.findByText(BANNER)).toBeTruthy();
    expect(screen.queryByText(/Authorize for acme/)).toBeNull();
  });

  it("flags a listed org on its own group, not the hidden-orgs banner", async () => {
    show(["2"]);
    const link = await screen.findByRole("link", { name: /Authorize for acme \(SAML SSO\)/ });
    expect(link.getAttribute("href")).toBe("https://github.com/orgs/acme/sso");
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("shows no SSO warning without sso_partial", async () => {
    show();
    await screen.findByText("acme");
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(screen.queryByText(/Authorize for acme/)).toBeNull();
  });
});

const NONE = "No repositories found";
const inst = (id: number, login: string, type: "User" | "Organization" = "Organization"): Installation =>
  ({ id, account: { id: id * 10, login, type, avatar_url: "" }, repository_selection: "all", html_url: `https://github.com/${login}` });
const repo = (owner: string, name: string, id: number) => ({ id, name, full_name: `${owner}/${name}`, owner, private: false, permissions: { pull: true }, default_branch: "main", pushed_at: null, archived: false }) as unknown as RepoItem;
const names = (owner: string, from: number, n: number) => Array.from({ length: n }, (_, i) => repo(owner, `r${from + i}`, owner.length * 1000 + from + i));

type Page = { total: number; repos: RepoItem[]; sso_partial?: string[] };
/** Routes `/api/installations` and `/api/installations/:id/repos?page=N`; a page entry may be a promise or an Error. */
function mount(insts: Installation[], pages: Record<string, Page | Error | Promise<Page>>, sso_partial?: string[]) {
  m.api.mockImplementation(async (path: string) => {
    if (path === "/api/installations") return { total: insts.length, installations: insts, sso_partial };
    const [, id] = path.match(/installations\/(\d+)\/repos/)!;
    const page = new URL(path, "http://x").searchParams.get("page");
    const r = pages[`${id}:${page}`];
    if (!r) throw new Error(`unexpected ${path}`);
    if (r instanceof Error) throw r;
    return r;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><RouterProvider router={createMemoryRouter([{ path: "/", element: <Repos /> }])} /></QueryClientProvider>);
}
const search = (v: string) => fireEvent.change(screen.getByRole("textbox", { name: "Search repositories" }), { target: { value: v } });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("Repos search with no matches (spec §6.0 p.4)", () => {
  const me = inst(1, "bb", "User");
  const acme = inst(2, "acme");

  it("waits for every page of every group, then shows one Tomator and clears back to the groups", async () => {
    const acme2 = deferred<Page>();
    mount([acme, me], {
      "1:1": { total: 2, repos: names("bb", 0, 2) },
      "2:1": { total: 101, repos: names("acme", 0, 100) },
      "2:2": acme2.promise,
    });
    await screen.findAllByText("r0");
    search("zzz");
    // acme's second page is still loading: no verdict yet
    await vi.waitFor(() => expect(m.api).toHaveBeenCalledWith("/api/installations/2/repos?per_page=100&page=2"));
    expect(screen.queryByText(NONE)).toBeNull();
    await act(async () => acme2.resolve({ total: 101, repos: names("acme", 100, 1) }));
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.getAllByText(NONE)).toHaveLength(1);
    const art = document.querySelectorAll('img[src="/tomator/tomator-search.webp"]');
    expect(art).toHaveLength(1);
    expect(art[0]!.getAttribute("alt")).toBe("");
    expect(screen.queryByText("acme")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    const box = screen.getByRole("textbox", { name: "Search repositories" }) as HTMLInputElement;
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.getByText("acme")).toBeTruthy();
    expect(screen.getByText("bb")).toBeTruthy();
  });

  it("hides the empty state while \"Check again\" reloads the lists", async () => {
    const again = deferred<Page>();
    let calls = 0;
    mount([acme], { "2:1": { total: 1, repos: names("acme", 0, 1) } });
    await screen.findByText("r0");
    search("zzz");
    expect(await screen.findByText(NONE)).toBeTruthy();
    const base = m.api.getMockImplementation()!;
    m.api.mockImplementation((path: string) => (path.includes("/repos") && !calls++ ? again.promise : base(path)));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await vi.waitFor(() => expect(screen.queryByText(NONE)).toBeNull());
    await act(async () => again.resolve({ total: 1, repos: names("acme", 0, 1) }));
    expect(await screen.findByText(NONE)).toBeTruthy();
  });

  it("shows matches from a later page instead of the empty state", async () => {
    mount([acme], { "2:1": { total: 101, repos: names("acme", 0, 100) }, "2:2": { total: 101, repos: [repo("acme", "needle", 9)] } });
    await screen.findByText("acme");
    search("needle");
    expect(await screen.findByText("needle")).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("ignores blank searches", async () => {
    mount([acme], { "2:1": { total: 1, repos: names("acme", 0, 1) } });
    await screen.findByText("r0");
    search("   ");
    expect(screen.getByText("r0")).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("keeps a group's error and suppresses the empty state", async () => {
    mount([me, acme], { "1:1": { total: 1, repos: names("bb", 0, 1) }, "2:1": new Error("boom") });
    await screen.findByText("boom");
    search("zzz");
    await screen.findByText("boom");
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("keeps the error of a failed later page and suppresses the empty state", async () => {
    mount([acme], { "2:1": { total: 101, repos: names("acme", 0, 100) }, "2:2": new Error("page 2 failed") });
    await screen.findByText("acme");
    search("zzz");
    expect(await screen.findByText("page 2 failed")).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
    // the failed page is not retried in a loop
    expect(m.api.mock.calls.filter(([p]) => p === "/api/installations/2/repos?per_page=100&page=2")).toHaveLength(1);
  });

  it("keeps a group's partial SSO notice and suppresses the empty state", async () => {
    mount([me, acme], { "1:1": { total: 1, repos: names("bb", 0, 1) }, "2:1": { total: 1, repos: names("acme", 0, 1), sso_partial: ["x"] } });
    await screen.findAllByText("r0");
    search("zzz");
    expect(await screen.findByRole("link", { name: /Authorize for acme \(SAML SSO\)/ })).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("suppresses the empty state while organizations are hidden for SSO", async () => {
    mount([me], { "1:1": { total: 1, repos: names("bb", 0, 1) } }, ["99"]);
    await screen.findByText(BANNER);
    search("zzz");
    await screen.findByText(BANNER);
    expect(screen.queryByText(NONE)).toBeNull();
  });
});
