// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Installation } from "@/api/types";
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

beforeEach(() => m.api.mockReset());
afterEach(cleanup);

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
