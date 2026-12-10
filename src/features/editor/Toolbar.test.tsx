// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CiTree } from "@shared/schemas";
import { createEditorStore, type EditorStore } from "./store";
import { confirmDeleteJobs, ErrorBanner, Toolbar } from "./Toolbar";

const m = vi.hoisted(() => ({ setCenter: vi.fn(), getInternalNode: vi.fn() }));
vi.mock("@xyflow/react", async (orig) => ({ ...(await orig<object>()), useReactFlow: () => ({ setCenter: m.setCenter, getInternalNode: m.getInternalNode, getZoom: () => 1 }) }));

const BUILD = "on: workflow_call\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    outputs:\n      v: x\n  test:\n    needs: lint\n    runs-on: ubuntu-latest\n    env:\n      V: ${{ needs.lint.outputs.v }}\n";
const DEPLOY = "on: workflow_call\njobs:\n  ship:\n    runs-on: ubuntu-latest\n";
const B = "ci:.github/workflows/build.yml", D = "ci:.github/workflows/deploy.yml", E = "master:.github/workflows/main.yml";
const files = [
  { branch: "master", path: ".github/workflows/main.yml", text: "on: push\njobs: {}\n", oid: "3" },
  { branch: "ci", path: ".github/workflows/build.yml", text: BUILD, oid: "1" },
  { branch: "ci", path: ".github/workflows/deploy.yml", text: DEPLOY, oid: "2" },
];
const tree: CiTree = { skipped: [], baseHead: "a".repeat(40), defaultBranch: "master", layout: null, files };

let store: EditorStore;
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => f());
  store = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
  store.load(tree, { restore: false });
  render(<><Toolbar store={store} files={files} /><ErrorBanner store={store} /></>);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const addJob = (id: string, runsOn = "") => {
  fireEvent.click(screen.getByText("+ Job"));
  fireEvent.change(screen.getByLabelText("Job id"), { target: { value: id } });
  fireEvent.change(screen.getByLabelText("runs-on"), { target: { value: runsOn } });
};

describe("Toolbar", () => {
  it("Auto layout drops positions; Pin layout toggles the ci-graph.json change", () => {
    act(() => void store.move(`${B}#lint`, 5, 6));
    fireEvent.click(screen.getByText("Auto layout"));
    expect(store.layout()).toEqual({ v: 1, groups: {}, nodes: {} });
    const pin = screen.getByRole("button", { name: "Pin layout" });
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pin);
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    expect(store.changedFiles().map((f) => f.path)).toEqual([".github/ci-graph.json"]);
    fireEvent.click(pin);
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    expect(store.changedFiles()).toEqual([]);
  });

  it("adds a job to the first ci file, selects and centers it", () => {
    m.getInternalNode.mockReturnValue({ internals: { positionAbsolute: { x: 10, y: 20 } } });
    addJob("sign", "macos-latest");
    fireEvent.click(screen.getByText("Add"));
    expect(store.getState().texts[B]).toContain("  sign:\n    runs-on: macos-latest\n");
    expect(store.getState().selection).toEqual({ fileKey: B, nodeId: `${B}#sign` });
    expect(m.getInternalNode).toHaveBeenCalledWith(`${B}#sign`);
    expect(m.setCenter).toHaveBeenCalledWith(120, 56, { zoom: 1, duration: 300 });
    expect(screen.queryByLabelText("Job id")).toBeNull();
  });

  it("targets the selected ci file and ignores a read-only selection", () => {
    act(() => store.select({ fileKey: D }));
    addJob("pack");
    fireEvent.click(screen.getByText("Add"));
    expect(store.getState().texts[D]).toContain("  pack:\n    runs-on: ubuntu-latest\n");
    act(() => store.select({ fileKey: E }));
    addJob("x");
    fireEvent.click(screen.getByText("Add"));
    expect(store.getState().texts[B]).toContain("  x:\n");
  });

  it("validates the id and shows a rejected add in the banner", () => {
    addJob("1bad");
    expect((screen.getByText("Add") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Job id"), { target: { value: "lint" } });
    fireEvent.click(screen.getByText("Add"));
    expect(screen.getByRole("alert").textContent).toContain("job lint already exists");
    expect(screen.getByLabelText("Job id")).toBeTruthy(); // form stays open to fix the id
  });

  it("deletes the selected job after confirmation and reports referenced outputs", () => {
    const del = () => screen.getByText("Delete job") as HTMLButtonElement;
    expect(del().disabled).toBe(true);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    act(() => store.select({ fileKey: B, nodeId: `${B}#test` }));
    fireEvent.click(del());
    expect(store.getState().texts[B]).toBe(BUILD);
    confirm.mockReturnValue(true);
    act(() => store.select({ fileKey: B, nodeId: `${B}#lint` }));
    fireEvent.click(del());
    expect(store.getState().texts[B]).toBe(BUILD);
    expect(screen.getByRole("alert").textContent).toContain("outputs are referenced:\nline 11:");
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => store.select({ fileKey: B, nodeId: `${B}#test` }));
    fireEvent.click(del());
    expect(store.getState().texts[B]).not.toContain("test:");
  });

  it("deletes a job together with the selected job that references its outputs, in any order", () => {
    vi.stubGlobal("confirm", () => true);
    act(() => confirmDeleteJobs(store, [`${B}#lint`, `${B}#test`]));
    expect(store.getState().texts[B]).not.toMatch(/lint:|test:/);
    expect(store.getState().error).toBeUndefined();
  });

  it("keeps the error of a job that still cannot be deleted", () => {
    vi.stubGlobal("confirm", () => true);
    act(() => confirmDeleteJobs(store, [`${B}#lint`, `${D}#ship`]));
    expect(store.getState().texts[D]).not.toContain("ship:");
    expect(store.getState().texts[B]).toBe(BUILD);
    expect(store.getState().error).toContain("outputs are referenced");
  });
});
