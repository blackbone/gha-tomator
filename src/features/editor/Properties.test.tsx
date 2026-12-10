// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { CiTree } from "@shared/schemas";
import { Properties } from "./Properties";
import { createEditorStore, type EditorStore } from "./store";

const BUILD = "on: workflow_call\njobs:\n  lint:\n    runs-on: [self-hosted, linux]\n  test:\n    needs: [lint]\n    name: Test\n    runs-on: ubuntu-latest\n";
const BROKEN = "on: workflow_call\njobs:\n  x:\n    name: no runner\n";
const B = "ci:.github/workflows/build.yml", X = "ci:.github/workflows/broken.yml";
const files = [
  { branch: "ci", path: ".github/workflows/build.yml", text: BUILD, oid: "1" },
  { branch: "ci", path: ".github/workflows/broken.yml", text: BROKEN, oid: "2" },
];
const tree: CiTree = { skipped: [], baseHead: "a".repeat(40), defaultBranch: "master", layout: null, files };

let store: EditorStore;
const onDelete = vi.fn();
beforeEach(() => {
  sessionStorage.clear();
  store = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
  store.load(tree, { restore: false });
  render(<Properties store={store} canWrite onDelete={onDelete} />);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onDelete.mockReset();
});

const select = (job: string) => act(() => store.select({ fileKey: B, nodeId: `${B}#${job}` }));
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe("Properties", () => {
  it("removes a needs entry with the chip's ×", () => {
    select("test");
    expect(within(screen.getByRole("list", { name: "needs" })).getByText("lint")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove needs lint" }));
    expect(store.getState().texts[B]).not.toContain("needs:");
    expect(screen.queryByRole("list", { name: "needs" })).toBeNull();
  });

  it("disables the needs × without push permission", () => {
    cleanup();
    render(<Properties store={store} canWrite={false} onDelete={onDelete} />);
    select("test");
    expect((screen.getByRole("button", { name: "Remove needs lint" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("trailing spaces over the same value write nothing and are cleared", () => {
    select("test");
    fireEvent.change(input("name"), { target: { value: "Test  " } });
    fireEvent.blur(input("name"));
    expect(store.getState().texts[B]).toBe(BUILD);
    expect(input("name").value).toBe("Test");
  });

  it("Escape reverts the draft without editing the file", () => {
    select("test");
    fireEvent.change(input("name"), { target: { value: "Other" } });
    fireEvent.keyDown(input("name"), { key: "Escape" });
    expect(input("name").value).toBe("Test");
    expect(store.getState().texts[B]).toBe(BUILD);
  });

  it("Enter commits the edit", () => {
    select("test");
    input("name").focus();
    fireEvent.change(input("name"), { target: { value: "Unit" } });
    fireEvent.keyDown(input("name"), { key: "Enter" });
    expect(store.getState().texts[B]).toContain("name: Unit");
  });

  it("a rejected edit reverts the input", () => {
    vi.spyOn(store, "setField").mockReturnValue({ ok: false, error: "nope" });
    select("test");
    fireEvent.change(input("name"), { target: { value: "Other" } });
    fireEvent.blur(input("name"));
    expect(store.setField).toHaveBeenCalledWith(`${B}#test`, "name", "Other");
    expect(input("name").value).toBe("Test");
  });

  it("disables a locked field and explains why", () => {
    select("lint");
    expect(input("runs-on").disabled).toBe(true);
    expect(screen.getByText("not a scalar: edit in the YAML tab")).toBeTruthy();
    expect(input("name").disabled).toBe(false);
  });

  it("hands Delete job the node id", () => {
    select("lint");
    fireEvent.click(screen.getByText("Delete job"));
    expect(onDelete).toHaveBeenCalledWith(`${B}#lint`);
  });

  it("summarizes a selected file with its validation result", () => {
    act(() => store.select({ fileKey: B }));
    expect(screen.getByText(".github/workflows/build.yml")).toBeTruthy();
    expect(screen.getByText("2 jobs")).toBeTruthy();
    expect(screen.getByText("No validation issues")).toBeTruthy();
    act(() => store.select({ fileKey: X }));
    expect(screen.getByText("1 job")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Validation issues" })).getByText("job x: needs runs-on or uses")).toBeTruthy();
  });
});
