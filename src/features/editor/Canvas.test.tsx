// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Connection, Edge, Node } from "@xyflow/react";
import type { CiTree } from "@shared/schemas";
import { Canvas, type CanvasView } from "./Canvas";
import type { Live } from "./live";
import { createEditorStore, type EditorStore } from "./store";

type FlowProps = {
  nodes: Node[];
  edges: Edge[];
  nodesDraggable: boolean;
  nodesConnectable: boolean;
  deleteKeyCode: string[] | null;
  onConnect: (c: Connection) => void;
  onBeforeDelete: (p: { nodes: Node[]; edges: Edge[] }) => Promise<boolean>;
  onNodeDragStop: (e: unknown, node: Node, nodes: Node[]) => void;
  onNodeClick: (e: unknown, node: Node) => void;
  onPaneClick: () => void;
};
// Capture what Canvas hands to React Flow; rendering it needs layout APIs happy-dom lacks.
const flow = vi.hoisted(() => ({ props: null as unknown as FlowProps, api: vi.fn() }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: flow.api }));
vi.mock("@xyflow/react", async (orig) => ({
  ...(await orig<object>()),
  ReactFlow: (p: FlowProps) => {
    flow.props = p;
    return null;
  },
  Background: () => null,
  MiniMap: () => null,
  Controls: () => null,
}));

const BUILD = "on: workflow_call\njobs:\n  lint:\n    runs-on: ubuntu-latest\n  test:\n    needs: lint\n    runs-on: ubuntu-latest\n";
const B = "ci:.github/workflows/build.yml";
const tree: CiTree = { skipped: [], baseHead: "a".repeat(40), defaultBranch: "master", layout: null, files: [{ branch: "ci", path: ".github/workflows/build.yml", text: BUILD, oid: "1" }] };
const node = (id: string) => flow.props.nodes.find((n) => n.id === id)!;

let store: EditorStore;
const show = (canWrite = true, t = tree, view?: CanvasView) => {
  store = createEditorStore({ owner: "acme", repo: "app", canWrite });
  store.load(t, { restore: false });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><Canvas store={store} tree={t} owner="acme" repo="app" canWrite={canWrite} view={view} /></QueryClientProvider>);
};

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

describe("Canvas", () => {
  it("renders the built graph and disables dragging without write access", () => {
    show(false);
    expect(flow.props.nodes.map((n) => n.id)).toEqual([B, `${B}#lint`, `${B}#test`]);
    expect(flow.props.nodesDraggable).toBe(false);
    // a node's own `draggable: true` would override nodesDraggable
    expect(flow.props.nodes.some((n) => n.draggable)).toBe(false);
  });

  it("moves every dragged node once with its final position and rebuilds the graph", () => {
    show();
    const lint = { ...node(`${B}#lint`), position: { x: 5, y: 6 } };
    const group = { ...node(B), position: { x: 300, y: 400 } };
    act(() => flow.props.onNodeDragStop(null, lint, [lint, group]));
    expect(store.getState().positions).toEqual({ v: 1, groups: { [B]: { x: 300, y: 400 } }, nodes: { [`${B}#lint`]: { x: 5, y: 6 } } });
    expect(node(`${B}#lint`).position).toEqual({ x: 5, y: 6 });
    expect(node(B).position).toEqual({ x: 300, y: 400 });
  });

  it("enables connect and delete keys only with write access", () => {
    show(false);
    expect(flow.props.deleteKeyCode).toBeNull();
    expect(flow.props.nodesConnectable).toBe(false);
    cleanup();
    show();
    expect(flow.props.deleteKeyCode).toEqual(["Delete", "Backspace"]);
    expect(flow.props.nodesConnectable).toBe(true);
  });

  it("connects through the store and highlights a rejected cycle", () => {
    show();
    act(() => flow.props.onConnect({ source: `${B}#test`, target: `${B}#lint`, sourceHandle: null, targetHandle: null }));
    expect(store.getState().error).toBe("Edge test → lint rejected: cycle lint → test → lint");
    expect(node(`${B}#lint`).data.highlight).toBe(true);
    expect(store.getState().texts[B]).toBe(BUILD);
  });

  it("routes deletions to the store and never deletes locally", async () => {
    show();
    const edge = flow.props.edges.find((e) => e.type === "needs")!;
    expect(edge).toMatchObject({ source: `${B}#lint`, target: `${B}#test`, deletable: true });
    let r!: boolean;
    await act(async () => void (r = await flow.props.onBeforeDelete({ nodes: [], edges: [edge] })));
    expect(r).toBe(false);
    expect(store.getState().texts[B]).not.toContain("needs:");
    expect(flow.props.edges).toEqual([]);

    vi.stubGlobal("confirm", () => true);
    // a deleted node arrives with its connected edges: only the job is deleted
    await act(async () => void (r = await flow.props.onBeforeDelete({ nodes: [node(`${B}#lint`)], edges: [edge] })));
    vi.unstubAllGlobals();
    expect(r).toBe(false);
    expect(store.getState().texts[B]).not.toContain("lint:");
  });

  it("deletes a mixed selection: selected jobs and the needs edges that do not touch them", async () => {
    show();
    act(() => void store.setText(B, `${BUILD}  pkg:\n    needs: test\n    runs-on: ubuntu-latest\n`));
    const edge = (src: string) => flow.props.edges.find((e) => e.source === `${B}#${src}`)!;
    vi.stubGlobal("confirm", () => true);
    // job lint + unrelated edge test → pkg; React Flow adds lint → test, which goes with the job
    await act(async () => void (await flow.props.onBeforeDelete({ nodes: [node(`${B}#lint`)], edges: [edge("test"), edge("lint")] })));
    vi.unstubAllGlobals();
    const text = store.getState().texts[B]!;
    expect(text).not.toContain("lint:");
    expect(text).not.toContain("needs:");
    expect(text).toContain("pkg:");
  });

  it("deletes every selected job after one confirmation", async () => {
    show();
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await act(async () => void (await flow.props.onBeforeDelete({ nodes: [node(`${B}#lint`), node(`${B}#test`)], edges: [] })));
    vi.unstubAllGlobals();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("jobs lint, test?"));
    expect(store.getState().texts[B]).not.toMatch(/lint:|test:/);
  });

  it("maps clicks to the store selection and keeps it across rebuilds", () => {
    show();
    act(() => flow.props.onNodeClick(null, node(`${B}#test`)));
    expect(store.getState().selection).toEqual({ fileKey: B, nodeId: `${B}#test` });
    act(() => flow.props.onNodeClick(null, node(B)));
    expect(store.getState().selection).toEqual({ fileKey: B });
    act(() => flow.props.onNodeClick(null, node(`${B}#lint`)));
    act(() => void store.move(`${B}#test`, 1, 2)); // rebuild
    expect(node(`${B}#lint`).selected).toBe(true);
    expect(node(`${B}#test`).selected).toBeFalsy();
    act(() => flow.props.onPaneClick());
    expect(store.getState().selection).toEqual({});
  });

  describe("View", () => {
    const E = "master:.github/workflows/main.yml";
    const withEntry: CiTree = { ...tree, files: [...tree.files, { branch: "master", path: ".github/workflows/main.yml", text: "on: push\njobs:\n  call:\n    uses: acme/app/.github/workflows/build.yml@ci\n", oid: "2" }] };
    const run = { id: 7, run_number: 42, head_branch: "master", head_sha: "abc1234def", status: "in_progress", conclusion: null };
    const jobs = [
      { name: "call / lint", status: "completed", conclusion: "failure" },
      { name: "call / test", status: "in_progress", conclusion: null },
    ];
    const live = (id: string) => node(id).data.live as Live | undefined;

    it("outlines frames and jobs with the last run, ci jobs by `caller / called`, read-only, and opens runs on click", async () => {
      flow.api.mockImplementation((path: string) => Promise.resolve(path.includes("/runs?") ? { runs: [run] } : { run, jobs, artifacts: [] }));
      const onOpen = vi.fn();
      show(false, withEntry, { branch: "master", onOpen });
      await waitFor(() => expect(live(E)).toBeDefined());
      expect(flow.api).toHaveBeenCalledWith("/api/r/acme/app/runs?workflow=main.yml&per_page=1&branch=master");
      expect(flow.api).toHaveBeenCalledWith("/api/r/acme/app/runs/7");
      expect(live(E)).toMatchObject({ tone: "warn", pulse: true, run: { run_number: 42 } });
      expect(live(`${E}#call`)).toMatchObject({ tone: "warn", pulse: true });
      expect(live(B)).toMatchObject({ tone: "warn", pulse: true, run: { id: 7 } });
      expect(live(`${B}#lint`)).toEqual({ tone: "bad", pulse: false, run: undefined });
      expect(live(`${B}#test`)).toMatchObject({ tone: "warn", pulse: true });
      expect(flow.props.nodesDraggable).toBe(false);
      expect(flow.props.deleteKeyCode).toBeNull();

      act(() => flow.props.onNodeClick(null, node(`${B}#lint`)));
      expect(onOpen).toHaveBeenLastCalledWith(["main.yml"]);
      act(() => flow.props.onNodeClick(null, node(E)));
      expect(onOpen).toHaveBeenLastCalledWith(["main.yml"]);
      act(() => flow.props.onPaneClick());
      expect(onOpen).toHaveBeenLastCalledWith(null);
    });

    it("loads no runs in Edit", () => {
      flow.api.mockClear();
      show(true, withEntry);
      expect(flow.api).not.toHaveBeenCalled();
      expect(live(E)).toBeUndefined();
    });
  });
});
