// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/api/client";
import { AuthGate } from "./auth";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><AuthGate>signed in</AuthGate></QueryClientProvider>);
  return qc;
}

afterEach(() => {
  cleanup();
  m.api.mockReset();
});

describe("AuthGate while checking the session", () => {
  it("shows a blinking, decorative Tomator announced as Loading… until the session resolves", async () => {
    let resolve!: (me: unknown) => void;
    m.api.mockReturnValue(new Promise((r) => (resolve = r)));
    show();

    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading…");
    const img = status.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/tomator/tomator.webp");
    expect(img.getAttribute("alt")).toBe("");
    expect(img.classList.contains("tomator-blink")).toBe(true);
    expect(screen.queryByText("signed in")).toBeNull();

    await act(async () => resolve({ login: "bb" }));

    expect(await screen.findByText("signed in")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("goes from loading to the sign-in screen on 401", async () => {
    m.api.mockRejectedValue(new ApiError(401, null));
    show();
    expect(screen.getByRole("status")).toBeTruthy();

    expect(await screen.findByText(/Sign in with GitHub/)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the signed-in screen during a background refresh of the session", async () => {
    m.api.mockResolvedValue({ login: "bb" });
    const qc = show();
    await screen.findByText("signed in");
    let resolve!: (me: unknown) => void;
    m.api.mockReturnValue(new Promise((r) => (resolve = r)));

    act(() => void qc.invalidateQueries({ queryKey: ["me"] }));

    await waitFor(() => expect(m.api).toHaveBeenCalledTimes(2));
    expect(qc.getQueryState(["me"])?.fetchStatus).toBe("fetching");
    expect(screen.getByText("signed in")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => resolve({ login: "bb" }));
    expect(screen.getByText("signed in")).toBeTruthy();
  });
});

describe("AuthGate on gk:unauth", () => {
  it("drops every cached query of the expired session", async () => {
    m.api.mockResolvedValue({ login: "bb" });
    const qc = show();
    await screen.findByText("signed in");
    qc.setQueryData(["run", "acme", "app", 1], { id: 1 });
    m.api.mockRejectedValue(new ApiError(401, null));

    act(() => void window.dispatchEvent(new Event("gk:unauth")));

    expect(await screen.findByText(/Your session has expired/)).toBeTruthy();
    expect(qc.getQueryData(["run", "acme", "app", 1])).toBeUndefined();
    expect(qc.getQueryData(["me"])).toBeUndefined();
  });

  it("shows the plain sign-in screen when nobody was signed in", async () => {
    m.api.mockRejectedValue(new ApiError(401, null));
    show();
    await screen.findByText(/Sign in with GitHub/);

    act(() => void window.dispatchEvent(new Event("gk:unauth")));

    expect(screen.queryByText(/Your session has expired/)).toBeNull();
  });
});
