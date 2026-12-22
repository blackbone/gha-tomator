// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Me } from "@/api/types";
import { Layout } from "@/components/Layout";
import { SignIn } from "./auth";
import { Install } from "./Install";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));

const ME: Me = { login: "bb", id: 1, name: null, avatar_url: "https://avatars.example/bb", appSlug: "gha-tomator" };
/** Files under public/ that Vite copies into the build; keys look like `/public/tomator/tomator.webp`. */
const PUBLIC = new Set(Object.keys(import.meta.glob("/public/tomator/*.webp")).map((k) => k.replace(/^\/public/, "")));

function client() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["me"], ME);
  return qc;
}

function route(path: string, element: React.ReactNode, at = path) {
  render(<QueryClientProvider client={client()}><RouterProvider router={createMemoryRouter([{ path, element, children: [{ index: true, element: null }, { path: "actions", element: null }] }], { initialEntries: [at] })} /></QueryClientProvider>);
}

/** The one decorative Tomator inside `el`: shipped in public/, no spoken label. */
function mark(el: HTMLElement, src: string) {
  const img = el.querySelector(`img[src="${src}"]`)!;
  expect(img).toBeTruthy();
  expect(img.getAttribute("alt")).toBe("");
  expect(PUBLIC.has(src)).toBe(true);
  return img;
}

afterEach(() => {
  cleanup();
  m.api.mockReset();
  history.replaceState(null, "", "/");
});

describe("Header", () => {
  it("names the home link gha-tomator with a 28 px mark, and keeps the repo navigation", async () => {
    route("/:owner/:repo", <Layout />, "/acme/app/actions");

    const home = await screen.findByRole("link", { name: "gha-tomator" });
    expect(home.getAttribute("href")).toBe("/");
    const img = mark(home, "/tomator/tomator.webp");
    expect([img.getAttribute("width"), img.getAttribute("height")]).toEqual(["28", "28"]);
    // The wordmark hides on narrow screens; the link's own label keeps the name.
    expect(home.querySelector("span")!.className).toMatch(/\bhidden\b.*\bsm:inline\b/);
    // DAG first, then Actions; the tabs keep the header's branch selection
    const nav = within(screen.getByRole("navigation"));
    expect(nav.getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([["DAG", "/acme/app/editor"], ["Actions", "/acme/app/actions"]]);
    expect(screen.getByRole("link", { name: "Source on GitHub" })).toBeTruthy();
  });
});

describe("Header branch selector", () => {
  it("offers All branches (default) and the repo's branches, and carries the choice into the tabs", async () => {
    m.api.mockImplementation((path: string) => Promise.resolve(path.endsWith("/branches") ? [{ name: "main", sha: "a", protected: false }, { name: "dev", sha: "b", protected: false }] : null));
    route("/:owner/:repo", <Layout />, "/acme/app/actions");
    const select = screen.getByRole("combobox", { name: "Branch" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    await screen.findByRole("option", { name: "dev" });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["All branches", "main", "dev"]);
    fireEvent.change(select, { target: { value: "dev" } });
    expect(screen.getByRole("link", { name: "DAG" }).getAttribute("href")).toBe("/acme/app/editor?branch=dev");
    expect(screen.getByRole("link", { name: "Actions" }).getAttribute("href")).toBe("/acme/app/actions?branch=dev");
  });
});

describe("SignIn", () => {
  const card = () => screen.getByRole("link", { name: /Sign in with GitHub|Try again/ }).parentElement!;

  it.each([
    ["signed out", false, "/", /Checks, manual builds/],
    ["session expired", true, "/", /Your session has expired/],
    ["sign-in error", false, "/?error=denied", /Sign-in didn't complete/],
  ])("%s: the 88 px mark sits over the card, above the title, next to the GitHub action", (_, expired, url, title) => {
    history.replaceState(null, "", url);
    render(<SignIn expired={expired} />);

    const img = mark(card(), "/tomator/tomator.webp");
    expect([img.getAttribute("width"), img.getAttribute("height")]).toEqual(["88", "88"]);
    expect(img.className).toMatch(/\babsolute\b/);
    expect(card().firstElementChild).toBe(img);
    expect(screen.getByText(title)).toBeTruthy();
    const action = screen.getByRole("link", { name: /Sign in with GitHub|Try again/ });
    expect(action.querySelector("svg")).toBeTruthy();
  });
});

describe("Install", () => {
  it("shows Tomator with a wrench beside the guidance, the install link and Check again", async () => {
    m.api.mockResolvedValue({ total: 0, installations: [] });
    route("/install", <Install />);

    const title = await screen.findByRole("heading", { name: "App not installed" });
    const panel = title.closest("div")!.parentElement!;
    mark(panel, "/tomator/tomator-install.webp");
    const install = within(panel).getByRole("link");
    expect(install.getAttribute("href")).toBe("https://github.com/apps/gha-tomator/installations/new");
    expect(install.querySelector("svg")).toBeTruthy();
    // the first installations fetch shows "Checking…" until it settles
    expect(await within(panel).findByRole("button", { name: "Check again" })).toBeTruthy();
  });
});
