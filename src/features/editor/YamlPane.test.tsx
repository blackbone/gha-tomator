// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import type { CiTree } from "@shared/schemas";
import { createEditorStore } from "./store";
import { DEBOUNCE_MS, YamlPane } from "./YamlPane";

const BUILD = "on: workflow_call\njobs:\n  lint:\n    runs-on: ubuntu-latest\n  test:\n    needs: lint\n    runs-on: ubuntu-latest\n";
const ENTRY = "on: push\njobs:\n  call:\n    uses: acme/app/.github/workflows/build.yml@ci\n";
const B = "ci:.github/workflows/build.yml";
const E = "master:.github/workflows/main.yml";
const tree: CiTree = {
  baseHead: "a".repeat(40),
  defaultBranch: "master",
  layout: null,
  skipped: [],
  files: [
    { branch: "master", path: ".github/workflows/main.yml", text: ENTRY, oid: "2" },
    { branch: "ci", path: ".github/workflows/build.yml", text: BUILD, oid: "1" },
  ],
};

function show(canWrite = true, selection?: { fileKey?: string; nodeId?: string }) {
  const store = createEditorStore({ owner: "acme", repo: "app", canWrite });
  store.load(tree, { restore: false });
  if (selection) store.select(selection);
  const r = render(<YamlPane store={store} canWrite={canWrite} />);
  const view = EditorView.findFromDOM(r.container.querySelector(".cm-editor") as HTMLElement)!;
  return { store, view, ...r };
}
const type = (v: EditorView, at: number, insert: string) => act(() => v.dispatch({ changes: { from: at, insert } }));
const cursorLine = (v: EditorView) => v.state.doc.lineAt(v.state.selection.main.head).number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("YamlPane", () => {
  it("shows the first ci file and writes edits to the store after the debounce", () => {
    const { store, view } = show();
    expect(screen.getByText(B)).toBeTruthy();
    expect(view.state.doc.toString()).toBe(BUILD);
    type(view, 0, "# hi\n");
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS - 1));
    expect(store.getState().texts[B]).toBe(BUILD);
    act(() => vi.advanceTimersByTime(1));
    expect(store.getState().texts[B]).toBe(`# hi\n${BUILD}`);
  });

  it("keeps an invalid edit verbatim and lists the parse error", () => {
    const { store, view } = show();
    type(view, view.state.doc.length, "  bad: [\n");
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    expect(store.getState().texts[B]).toBe(`${BUILD}  bad: [\n`);
    const issue = screen.getByRole("button", { name: /^line 9\b/ });
    fireEvent.click(issue);
    expect(cursorLine(view)).toBe(9);
  });

  it("is read-only for entry files and without push permission", () => {
    expect(show(true, { fileKey: E }).view.state.readOnly).toBe(true);
    cleanup();
    expect(show(false).view.state.readOnly).toBe(true);
    expect(screen.getByText("· read-only")).toBeTruthy();
  });

  it("lists a cycle with its line; clicking moves the cursor there", () => {
    const { store, view } = show();
    act(() => void store.setText(B, BUILD.replace("  lint:\n", "  lint:\n    needs: test\n")));
    const issue = screen.getByRole("button", { name: /line 3.*needs cycle: lint → test → lint/ });
    fireEvent.click(issue);
    expect(cursorLine(view)).toBe(3);
  });

  it("starts at the selected job's key line", () => {
    expect(cursorLine(show(true, { fileKey: B, nodeId: `${B}#test` }).view)).toBe(5);
  });

  it("follows store edits made elsewhere and flushes pending typing on unmount", () => {
    const { store, view, unmount } = show();
    act(() => void store.addJob(B, "pkg"));
    expect(view.state.doc.toString()).toBe(store.getState().texts[B]);
    type(view, 0, "# x\n");
    unmount();
    expect(store.getState().texts[B]!.startsWith("# x\n")).toBe(true);
  });

  it("flushes typing on blur, so a toolbar edit right after keeps both changes", () => {
    const { store, view } = show();
    type(view, 0, "# typed\n");
    fireEvent.blur(view.contentDOM);
    act(() => void store.addJob(B, "pkg"));
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    const text = store.getState().texts[B]!;
    expect(text.startsWith("# typed\n")).toBe(true);
    expect(text).toContain("  pkg:");
    expect(view.state.doc.toString()).toBe(text);
  });

  it("keeps CRLF line endings", () => {
    const crlf = BUILD.replaceAll("\n", "\r\n");
    const s2 = createEditorStore({ owner: "acme", repo: "app", canWrite: true });
    s2.load({ ...tree, files: [{ ...tree.files[1]!, text: crlf }] }, { restore: false });
    const r = render(<YamlPane store={s2} canWrite />);
    const v = EditorView.findFromDOM(r.container.querySelector(".cm-editor") as HTMLElement)!;
    type(v, 0, "# c\r\n");
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    expect(s2.getState().texts[B]).toBe(`# c\r\n${crlf}`);
  });
});
