// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Workflow } from "@/api/types";
import { DispatchForm, inputParam } from "./DispatchForm";

const m = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));

const WF: Workflow = { id: 9, name: "Deploy", path: ".github/workflows/deploy.yml", state: "active", html_url: "", dispatchable: true };
const MAIN = `run-name: deploy \${{ inputs.ref }} \${{ inputs.count }} \${{ inputs.dry }} \${{ inputs.target }} \${{ inputs.env }}
on:
  workflow_dispatch:
    inputs:
      ref: { type: string, required: true, description: Tag to deploy }
      count: { type: number, default: 1 }
      dry: { type: boolean, default: true, description: Only plan }
      target: { type: choice, options: [eu, us] }
      env: { type: environment, required: true }
`;
const DEV = `on:
  workflow_dispatch:
    inputs:
      note: { type: string }
`;

beforeEach(() => {
  m.api.mockReset();
  m.api.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === "POST") return { workflow_run_id: 5 };
    if (path.endsWith("/branches")) return [{ name: "main" }, { name: "dev" }];
    if (path.endsWith("/environments")) return ["prod", "stage"];
    if (path.includes("/file?")) return { text: path.includes("ref=dev") ? DEV : MAIN, sha: "x" };
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(cleanup);

function show(canWrite = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: "/:owner/:repo/actions", element: <DispatchForm wf={WF} defaultBranch="main" canWrite={canWrite} /> }, { path: "/:owner/:repo/runs/:id", element: <p>run card</p> }],
    { initialEntries: ["/o/r/actions"] },
  );
  const { container } = render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return { form: () => container.querySelector("form")!, router };
}
const field = (form: HTMLFormElement, name: string) => form.querySelector<HTMLInputElement & HTMLSelectElement>(`[name="${name}"]`)!;
const posts = () => m.api.mock.calls.filter(([, init]) => init?.method === "POST");

describe("DispatchForm WebMCP", () => {
  it("declares the form as a tool the user submits", async () => {
    const { form } = show();
    await screen.findByLabelText(/^ref/);
    expect(form().getAttribute("toolname")).toBe("run_workflow");
    expect(form().getAttribute("tooldescription")).toMatch(/Deploy.*filling alone never starts a run/);
    expect(form().hasAttribute("toolautosubmit")).toBe(false);
  });

  it("names every field, keeps workflow inputs apart from the branch and describes each one", async () => {
    const { form } = show();
    await waitFor(() => expect(field(form(), inputParam("env")).querySelectorAll("option")).toHaveLength(2));
    const fields = [...form().querySelectorAll("input, select")];
    expect(fields.map((f) => f.getAttribute("name"))).toEqual(["ref", "inputs.ref", "inputs.count", "inputs.dry", "inputs.target", "inputs.env"]);
    for (const f of fields) expect(f.getAttribute("toolparamdescription")).toBeTruthy();

    expect(field(form(), "ref").tagName).toBe("SELECT");
    expect(field(form(), "ref").getAttribute("toolparamdescription")).toMatch(/Branch/);
    expect(field(form(), "inputs.ref").type).toBe("text");
    expect(field(form(), "inputs.ref").getAttribute("toolparamdescription")).toBe("Tag to deploy Type: string. Required.");
    expect(field(form(), "inputs.count").type).toBe("number");
    expect(field(form(), "inputs.dry").type).toBe("checkbox");
    expect(field(form(), "inputs.dry").getAttribute("toolparamdescription")).toBe("Only plan Type: boolean.");
    expect([...field(form(), "inputs.target").options].map((o) => o.value)).toEqual(["eu", "us"]);
    expect([...field(form(), "inputs.env").options].map((o) => o.value)).toEqual(["prod", "stage"]);
  });

  it("follows the fields of the workflow file on the selected branch", async () => {
    const { form } = show();
    await screen.findByLabelText(/^ref/);
    fireEvent.change(field(form(), "ref"), { target: { value: "dev" } });
    await waitFor(() => expect(field(form(), "inputs.note")).toBeTruthy());
    expect([...form().querySelectorAll("[name]")].map((f) => f.getAttribute("name"))).toEqual(["ref", "inputs.note"]);
  });

  it("filling the form never dispatches; the user's submit does, with the filled values", async () => {
    const { form, router } = show();
    await screen.findByLabelText(/^ref/);
    fireEvent.change(field(form(), "inputs.ref"), { target: { value: "v1" } });
    fireEvent.click(field(form(), "inputs.dry"));
    fireEvent.change(field(form(), "inputs.target"), { target: { value: "us" } });
    await waitFor(() => expect(field(form(), "inputs.env").options).toHaveLength(2));
    fireEvent.change(field(form(), "inputs.env"), { target: { value: "stage" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run workflow" })).toHaveProperty("disabled", false));
    expect(posts()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Run workflow" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/o/r/runs/5"));
    expect(posts()).toEqual([["/api/r/o/r/dispatch", { method: "POST", body: { workflow: 9, ref: "main", inputs: { ref: "v1", count: "1", dry: false, target: "us", env: "stage" } } }]]);
  });

  it("keeps validation: a missing required input blocks submit", async () => {
    const { form } = show();
    await screen.findByLabelText(/^ref/);
    expect(screen.getByText(/^Required: ref/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run workflow" })).toHaveProperty("disabled", true);
    expect(field(form(), "inputs.ref").required).toBe(true);
    expect(posts()).toEqual([]);
  });

  it("without write access offers no tool and keeps submit disabled", async () => {
    const { form } = show(false);
    await screen.findByLabelText(/^ref/);
    expect(form().hasAttribute("toolname")).toBe(false);
    expect(form().hasAttribute("tooldescription")).toBe(false);
    expect(screen.getByRole("button", { name: "Run workflow" })).toHaveProperty("disabled", true);
    expect(posts()).toEqual([]);
  });
});
