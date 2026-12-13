// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

afterEach(cleanup);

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
