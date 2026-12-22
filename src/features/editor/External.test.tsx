// @vitest-environment happy-dom
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Edge, Node } from "@xyflow/react";
import type { CiTree } from "@shared/schemas";
import { ApiError } from "@/api/client";
import type { UsesSource } from "@/api/types";
import { Editor } from "./Editor";
import type { Live } from "./live";

type FlowProps = { nodes: Node[]; edges: Edge[]; nodesDraggable: boolean; nodesConnectable: boolean; deleteKeyCode: string[] | null; onNodeClick: (e: unknown, n: Node) => void; onNodeDoubleClick: (e: unknown, n: Node) => void };

// React Flow needs layout APIs happy-dom lacks: capture the props of the repo graph and of the opened external graph.
const m = vi.hoisted(() => ({ api: vi.fn(), repo: null as FlowProps | null, ext: null as FlowProps | null, repoMounts: 0 }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/features/repo", () => ({ useRepoParams: () => ({ owner: "acme", repo: "app", base: "/api/r/acme/app" }), useRepo: () => ({ isPending: false, isError: false, data: { permissions: { push: true } } }), useBranchParam: () => ["", vi.fn()] }));
vi.mock("@/features/auth/auth", () => ({ useMe: () => ({ data: { login: "bb" } }) }));
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@xyflow/react", async (orig) => ({
  ...(await orig<object>()),
  useReactFlow: () => ({ fitView: vi.fn() }),
  ReactFlow: (p: FlowProps) => {
    const ext = p.nodes.some((n) => n.id === "ext");
    if (ext) m.ext = p;
    else m.repo = p;
    useEffect(() => {
      if (!ext) m.repoMounts++;
    }, [ext]);
    return null;
  },
  Background: () => null,
  MiniMap: () => null,
  Controls: () => null,
}));

const ENTRY = `on: push
jobs:
  call:
    uses: acme/app/.github/workflows/build.yml@ci
  ext:
    uses: org/lib/.github/workflows/reuse.yml@v1
  foreign:
    uses: other/lib/.github/workflows/reuse.yml@v1
`;
const BUILD = `on: workflow_call
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: org/act/composite@v2
`;
const REUSE = `on:
  workflow_call:
    inputs:
      target: { required: true }
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - run: echo a
  b:
    needs: a
    uses: org/lib/.github/workflows/deep.yml@v1
`;
const DEEP = "on: workflow_call\njobs:\n  x:\n    runs-on: ubuntu-latest\n";
const COMPOSITE = "name: Composite\nruns:\n  using: composite\n  steps:\n    - name: one\n      run: echo 1\n    - uses: actions/checkout@v4\n      if: always()\n";
const NODE = "name: Checkout\nruns:\n  using: node20\n  main: dist/index.js\n";
const SOURCES: Record<string, UsesSource> = {
  "org/lib/.github/workflows/reuse.yml@v1": { kind: "workflow", path: ".github/workflows/reuse.yml", ref: "v1", text: REUSE },
  "other/lib/.github/workflows/reuse.yml@v1": { kind: "workflow", path: ".github/workflows/reuse.yml", ref: "v1", text: REUSE },
  "org/lib/.github/workflows/deep.yml@v1": { kind: "workflow", path: ".github/workflows/deep.yml", ref: "v1", text: DEEP },
  "org/act/composite@v2": { kind: "action", path: "composite/action.yml", ref: "v2", text: COMPOSITE },
  "actions/checkout@v4": { kind: "action", path: "action.yml", ref: "v4", text: NODE },
};
const tree: CiTree = {
  skipped: [], baseHead: "a".repeat(40), defaultBranch: "master", layout: null, heads: { master: "b".repeat(40) },
  files: [
    { branch: "master", path: ".github/workflows/main.yml", text: ENTRY, oid: "1" },
    { branch: "ci", path: ".github/workflows/build.yml", text: BUILD, oid: "2" },
  ],
};
const RUN = { id: 7, run_number: 3, status: "in_progress", conclusion: null, head_branch: "master", head_sha: "c".repeat(40) };
const job = (name: string, status: string, conclusion: string | null, steps: { name: string; status: string; conclusion: string | null }[] = []) => ({ id: name.length, name, status, conclusion, steps });
const JOBS = [
  job("ext", "in_progress", null),
  job("ext / a", "completed", "success"),
  job("ext / b / x", "in_progress", null),
  job("foreign / a", "completed", "failure"),
  job("call / lint", "completed", "success", [{ name: "Run org/act/composite@v2", status: "completed", conclusion: "failure" }]),
];

function api(path: string) {
  if (path === "/api/r/acme/app/ci-tree") return Promise.resolve(tree);
  if (path === "/api/installations") return Promise.resolve({ total: 1, installations: [{ id: 1, account: { id: 1, login: "Org", type: "Organization" } }] });
  if (path.startsWith("/api/r/acme/app/runs?")) return Promise.resolve({ runs: [RUN] });
  if (path === "/api/r/acme/app/runs/7") return Promise.resolve({ run: RUN, jobs: JOBS, artifacts: [] });
  if (path.startsWith("/api/uses?uses=")) {
    const s = SOURCES[decodeURIComponent(path.slice("/api/uses?uses=".length))];
    return s ? Promise.resolve(s) : Promise.reject(new ApiError(404, { error: "github", status: 404, message: "Not Found" }));
  }
  return Promise.reject(new Error(`unmocked ${path}`));
}

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "/:owner/:repo/editor", element: <Editor /> }], { initialEntries: ["/acme/app/editor"] });
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}

const E = "master:.github/workflows/main.yml";
const repoNode = (id: string) => m.repo!.nodes.find((n) => n.id === id)!;
const extNode = (id: string) => m.ext!.nodes.find((n) => n.id === id)!;
const live = (id: string) => (extNode(id).data as { live?: Live }).live;
const crumbs = () => within(screen.getByRole("navigation", { name: "Graph breadcrumbs" })).getAllByRole("listitem").map((li) => li.textContent!.replace("›", ""));
const dbl = (p: FlowProps | null, n: Node) => act(() => p!.onNodeDoubleClick({}, n));
const openByRef = async (uses: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Open owner/repo[/path]@ref" }), { target: { value: uses } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
};
const esc = () => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
const waitExt = async (id: string) => vi.waitFor(() => expect(m.ext?.nodes.some((n) => n.id === id)).toBe(true));

beforeEach(() => {
  sessionStorage.clear();
  m.repo = m.ext = null;
  m.repoMounts = 0;
  m.api.mockReset().mockImplementation(api);
});
afterEach(cleanup);

describe("A20: external uses as read-only graphs", () => {
  it("opens a reusable workflow from a job, a nested call one level deeper, and returns level by level with the repo graph kept", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await vi.waitFor(() => expect(m.repo?.deleteKeyCode).not.toBeNull());
    // own ci call: not external
    await dbl(m.repo, repoNode(`${E}#call`));
    expect(crumbs()).toEqual(["acme/app"]);
    await dbl(m.repo, repoNode(`${E}#ext`));
    await waitExt("ext#a");
    expect(crumbs()).toEqual(["acme/app", "org/lib/.github/workflows/reuse.yml@v1"]);
    expect(m.ext!.nodes.map((n) => n.id)).toEqual(["ext", "ext#a", "ext#b"]);
    expect(m.ext!.edges.map((e) => e.id)).toEqual(["needs:ext#a->ext#b"]);
    expect(m.ext).toMatchObject({ nodesDraggable: false, nodesConnectable: false, deleteKeyCode: null });
    expect((extNode("ext").data as { info: string }).info).toBe("inputs: target*");
    // the hidden repo graph must not delete its selection on Delete
    expect(m.repo!.deleteKeyCode).toBeNull();
    // read-only properties of the clicked job
    act(() => m.ext!.onNodeClick({}, extNode("ext#b")));
    const props = screen.getByRole("complementary", { name: "Properties" });
    expect(within(props).getByText("org/lib/.github/workflows/deep.yml@v1")).toBeTruthy();
    expect(within(props).queryByRole("textbox")).toBeNull();

    await dbl(m.ext, extNode("ext#b"));
    await waitExt("ext#x");
    expect(crumbs()).toEqual(["acme/app", "org/lib/.github/workflows/reuse.yml@v1", "org/lib/.github/workflows/deep.yml@v1"]);
    await esc();
    await waitExt("ext#a");
    expect(crumbs()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "acme/app" }));
    expect(crumbs()).toEqual(["acme/app"]);
    expect(m.repoMounts).toBe(1);
    expect(m.repo!.deleteKeyCode).not.toBeNull();
  });

  it("has no toolbar edits over an external graph; a file in the list returns to the repo graph; Esc in a dialog stays there", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await vi.waitFor(() => expect(m.repo?.deleteKeyCode).not.toBeNull());
    act(() => m.repo!.onNodeClick({}, repoNode(`${E}#ext`)));
    expect(screen.getByRole("button", { name: "Auto layout" })).toBeTruthy();
    await dbl(m.repo, repoNode(`${E}#ext`));
    await waitExt("ext#a");
    for (const name of ["Delete job", "+ Job", "Auto layout"]) expect(screen.queryByRole("button", { name })).toBeNull();
    // Esc inside a dialog closes the dialog only
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.append(document.createElement("button"));
    document.body.append(dialog);
    act(() => void dialog.firstChild!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    dialog.remove();
    expect(crumbs()).toHaveLength(2);
    fireEvent.click(screen.getByTitle("ci:.github/workflows/build.yml"));
    expect(crumbs()).toEqual(["acme/app"]);
    expect(screen.getByRole("button", { name: "Auto layout" })).toBeTruthy();
  });

  it("opens a composite action from a step in the properties panel: steps in order", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await vi.waitFor(() => expect(m.repo).not.toBeNull());
    act(() => m.repo!.onNodeClick({}, repoNode("ci:.github/workflows/build.yml#lint")));
    fireEvent.click(within(screen.getByRole("complementary", { name: "Properties" })).getByRole("button", { name: "Open as graph" }));
    await waitExt("ext#1");
    expect(m.ext!.nodes.map((n) => [n.id, n.type, (n.data as { title?: string }).title])).toEqual([["ext", "group", undefined], ["ext#0", "step", "one"], ["ext#1", "step", "uses"]]);
    expect(m.ext!.nodes[2]!.data).toMatchObject({ sub: "actions/checkout@v4", if: true });
    expect(m.ext!.edges.map((e) => e.id)).toEqual(["needs:ext#0->ext#1"]);
    expect((extNode("ext").data as { label: string }).label).toBe("Composite");
    // nested action from a composite step
    await dbl(m.ext, extNode("ext#1"));
    await waitExt("ext#0");
    expect(crumbs()).toEqual(["acme/app", "org/act/composite@v2", "actions/checkout@v4"]);
  });

  it("opens a JavaScript action by ref as one node; a missing target shows its error with the breadcrumbs", async () => {
    show();
    await vi.waitFor(() => expect(m.repo).not.toBeNull());
    await openByRef("actions/checkout");
    expect(screen.getByRole("alert").textContent).toContain("owner/repo[/path]@ref");
    await openByRef("actions/checkout@v4");
    await waitExt("ext#0");
    expect(m.ext!.nodes.map((n) => [n.id, (n.data as { title?: string; sub?: string }).title, (n.data as { sub?: string }).sub])).toEqual([["ext", undefined, undefined], ["ext#0", "node20", "dist/index.js"]]);
    await openByRef("org/none@v1");
    expect(await screen.findByText(/Can't open/)).toBeTruthy();
    expect(crumbs()).toEqual(["acme/app", "actions/checkout@v4", "org/none@v1"]);
    await esc();
    await esc();
    expect(crumbs()).toEqual(["acme/app"]);
  });
});

describe("A21: live state of external targets in View", () => {
  const targetRuns = () => m.api.mock.calls.filter(([p]) => /\/api\/r\/(org|other)\//i.test(p as string));

  it("an own org's reusable workflow takes the caller run's `<caller> / <called>` jobs", async () => {
    show();
    await vi.waitFor(() => expect(m.repo).not.toBeNull());
    await dbl(m.repo, repoNode(`${E}#ext`));
    await vi.waitFor(() => expect(live("ext#a")).toBeTruthy());
    expect(live("ext#a")).toMatchObject({ tone: "ok", pulse: false });
    // a nested call takes its deeper `ext / b / …` jobs
    expect(live("ext#b")).toMatchObject({ tone: "warn", pulse: true });
    expect(live("ext")).toMatchObject({ tone: "warn", run: { id: 7 } });
    expect(targetRuns()).toEqual([]);
  });

  it("a composite action opened from a step takes that step's status", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await vi.waitFor(() => expect(m.repo).not.toBeNull());
    act(() => m.repo!.onNodeClick({}, repoNode("ci:.github/workflows/build.yml#lint")));
    fireEvent.click(within(screen.getByRole("complementary", { name: "Properties" })).getByRole("button", { name: "Open as graph" }));
    await waitExt("ext#1");
    // Edit has no live state
    expect(live("ext#0")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    await vi.waitFor(() => expect(live("ext#0")).toBeTruthy());
    for (const id of ["ext", "ext#0", "ext#1"]) expect(live(id)).toMatchObject({ tone: "bad" });
    expect(targetRuns()).toEqual([]);
  });

  it("a foreign owner and any target opened by ref have no outline", async () => {
    show();
    await vi.waitFor(() => expect(m.repo).not.toBeNull());
    await dbl(m.repo, repoNode(`${E}#foreign`));
    await waitExt("ext#a");
    await vi.waitFor(() => expect(m.api).toHaveBeenCalledWith("/api/installations"));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(m.ext!.nodes.every((n) => !(n.data as { live?: Live }).live)).toBe(true);
    await esc();
    await openByRef("org/lib/.github/workflows/reuse.yml@v1");
    await waitExt("ext#a");
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(m.ext!.nodes.every((n) => !(n.data as { live?: Live }).live)).toBe(true);
    expect(targetRuns()).toEqual([]);
  });
});
