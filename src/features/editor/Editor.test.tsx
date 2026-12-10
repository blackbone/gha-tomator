// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CiTree } from "@shared/schemas";
import { Editor } from "./Editor";
import { FileList } from "./FileList";
import type { EditorStore } from "./store";

const m = vi.hoisted(() => ({ api: vi.fn(), repo: {} as Record<string, unknown>, fitView: vi.fn(), store: null as null | EditorStore }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/features/repo", () => ({ useRepoParams: () => ({ owner: "acme", repo: "app", base: "/api/r/acme/app" }), useRepo: () => m.repo }));
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
// React Flow needs layout APIs happy-dom lacks; the graph itself is covered by model.test.ts.
vi.mock("./Canvas", () => ({
  Canvas: ({ store }: { store: EditorStore }) => {
    m.store = store;
    return null;
  },
}));
vi.mock("@xyflow/react", async (orig) => ({ ...(await orig<object>()), useReactFlow: () => ({ fitView: m.fitView }) }));

const BUILD = "on: workflow_call\njobs:\n  lint:\n    runs-on: ubuntu-latest\n";
const files = [
  { branch: "master", path: ".github/workflows/main.yml", text: "on: push\njobs: {}\n", oid: "3" },
  { branch: "ci", path: ".github/workflows/deploy.yml", text: BUILD, oid: "2" },
  { branch: "ci", path: ".github/workflows/build.yml", text: BUILD, oid: "1" },
  { branch: "release", path: ".github/workflows/main.yml", text: "on: push\njobs: {}\n", oid: "4" },
];
const HEAD = "c1a07e4".padEnd(40, "0");
// main added `CiTree.skipped`; spread so the fixture typechecks both before and after rebasing onto it
const SKIPPED = { skipped: [] as string[] };
const tree = (baseHead: string | null = HEAD): CiTree => ({ ...SKIPPED, baseHead, defaultBranch: "master", layout: null, files });
const writable = { isPending: false, isError: false, data: { permissions: { push: true } } };

function show(onPublish?: (f: unknown) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><Editor onPublish={onPublish} /></QueryClientProvider>);
}

beforeEach(() => {
  sessionStorage.clear();
  m.repo = writable;
  m.api.mockResolvedValue(tree());
});
afterEach(cleanup);

describe("Editor", () => {
  it("shows loading until the tree arrives", () => {
    m.api.mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByText("Loading workflows…")).toBeTruthy();
  });

  it("explains a missing ci branch", async () => {
    m.api.mockResolvedValue(tree(null));
    show();
    expect(await screen.findByText(/has no/)).toBeTruthy();
    expect(screen.queryByText("Publish…")).toBeNull();
  });

  it("shows the repo request error instead of the permission banner", async () => {
    m.repo = { isPending: false, isError: true, error: new Error("boom") };
    show();
    expect(await screen.findByText("boom")).toBeTruthy();
    expect(screen.queryByText(/Write access required/)).toBeNull();
  });

  it("offers the SAML SSO authorize link when an org blocks the token", async () => {
    const { ApiError } = await import("@/api/client");
    m.api.mockRejectedValue(new ApiError(403, { message: "sso", sso_url: "https://github.com/orgs/acme/sso" }));
    show();
    expect((await screen.findByText(/Authorize/)).getAttribute("href")).toBe("https://github.com/orgs/acme/sso");
  });

  it("goes to a file: selects its group and fits the view to it", async () => {
    show();
    fireEvent.click(await screen.findByText("release: main.yml"));
    expect(m.fitView).toHaveBeenCalledWith({ nodes: [{ id: "release:.github/workflows/main.yml" }], padding: 0.2 });
    expect(m.store!.getState().selection).toEqual({ fileKey: "release:.github/workflows/main.yml" });
  });

  it("switches between the Graph and YAML tabs; going to a file in YAML shows that file", async () => {
    show();
    const yamlTab = await screen.findByRole("tab", { name: "YAML" });
    fireEvent.click(yamlTab);
    expect(yamlTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("ci:.github/workflows/build.yml")).toBeTruthy();
    fireEvent.click(screen.getByText("release: main.yml"));
    expect(screen.getByText("release:.github/workflows/main.yml")).toBeTruthy();
    expect(m.fitView).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
    expect(screen.queryByRole("region", { name: "Issues" })).toBeNull();
  });

  it("keeps the workspace when a repo refetch fails but cached data exists", async () => {
    m.repo = { ...writable, isError: true, error: new Error("boom") };
    show();
    expect(await screen.findByText("ci @ c1a07e4")).toBeTruthy();
    expect(screen.queryByText("boom")).toBeNull();
  });

  it("shows the write access banner without push permission", async () => {
    m.repo = { isPending: false, isError: false, data: { permissions: { push: false } } };
    show();
    expect(await screen.findByText(/Write access required/)).toBeTruthy();
    expect(screen.queryByText("+ Job")).toBeNull();
  });

  it("disables Publish when clean and shows the ci HEAD", async () => {
    show();
    expect(await screen.findByText("ci @ c1a07e4")).toBeTruthy();
    expect(screen.getByText("No changes")).toBeTruthy();
    expect(screen.getByText("+ Job")).toBeTruthy();
    expect((screen.getByText("Publish…") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Write access required/)).toBeNull();
  });

  it("counts restored edits, marks the file and publishes the changed files", async () => {
    const after = BUILD.replace("ubuntu-latest", "macos-latest");
    sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: HEAD, texts: { "ci:.github/workflows/build.yml": after } }));
    const onPublish = vi.fn();
    show(onPublish);
    expect(await screen.findByText("1 change in 1 file")).toBeTruthy();
    expect(screen.getByText("build.yml").parentElement!.textContent).toContain("modified");
    fireEvent.click(screen.getByText("Publish…"));
    expect(onPublish).toHaveBeenCalledWith([{ path: ".github/workflows/build.yml", before: BUILD, after }]);
  });

  it("Pin layout alone enables Publish with ci-graph.json, and a move while pinned updates it", async () => {
    const onPublish = vi.fn();
    show(onPublish);
    await screen.findByText("No changes");
    fireEvent.click(screen.getByRole("button", { name: "Pin layout" }));
    expect(screen.getByText(/in 1 file$/)).toBeTruthy();
    const publish = screen.getByText("Publish…") as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    act(() => void m.store!.move("ci:.github/workflows/build.yml#lint", 500, 600));
    fireEvent.click(publish);
    const [[sent]] = onPublish.mock.calls as [[{ path: string; after: string }[]]];
    expect(sent.map((f) => f.path)).toEqual([".github/ci-graph.json"]);
    expect(JSON.parse(sent[0]!.after).nodes["ci:.github/workflows/build.yml#lint"]).toEqual({ x: 500, y: 600 });
  });
});

describe("Editor properties column", () => {
  const LINT = "ci:.github/workflows/build.yml#lint";
  const column = async () => within(await screen.findByRole("complementary", { name: "Properties" }));
  const selectLint = () => act(() => m.store!.select({ fileKey: "ci:.github/workflows/build.yml", nodeId: LINT }));
  afterEach(() => vi.unstubAllGlobals());

  it("prompts for a selection, then shows and edits the selected job", async () => {
    show();
    const col = await column();
    expect(col.getByText("Select a job to see its properties.")).toBeTruthy();
    selectLint();
    expect(col.getByText("lint")).toBeTruthy();
    const runsOn = col.getByLabelText("runs-on") as HTMLInputElement;
    expect(runsOn.value).toBe("ubuntu-latest");
    fireEvent.change(runsOn, { target: { value: "macos-latest" } });
    fireEvent.blur(runsOn);
    expect(m.store!.getState().texts["ci:.github/workflows/build.yml"]).toContain("runs-on: macos-latest");
    expect(screen.getByText("1 change in 1 file")).toBeTruthy();
  });

  it("deletes the job through the toolbar confirmation", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    show();
    const col = await column();
    selectLint();
    fireEvent.click(col.getByText("Delete job"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Delete job lint?"));
    expect(m.store!.getState().texts["ci:.github/workflows/build.yml"]).not.toContain("lint:");
  });

  it("keeps the job when the confirmation is declined", async () => {
    vi.stubGlobal("confirm", () => false);
    show();
    const col = await column();
    selectLint();
    fireEvent.click(col.getByText("Delete job"));
    expect(m.store!.getState().texts["ci:.github/workflows/build.yml"]).toBe(BUILD);
  });

  it("shows the job read-only without push permission", async () => {
    m.repo = { isPending: false, isError: false, data: { permissions: { push: false } } };
    show();
    const col = await column();
    selectLint();
    expect((col.getByLabelText("runs-on") as HTMLInputElement).disabled).toBe(true);
    expect(col.queryByText("Delete job")).toBeNull();
  });
});

describe("FileList", () => {
  it("lists ci files first, then read-only entry points, and goes to a file on click", () => {
    const onGo = vi.fn();
    render(<FileList files={files} changed={new Set(["ci:.github/workflows/deploy.yml"])} onGo={onGo} />);
    const items = screen.getAllByRole("button").map((b) => b.textContent);
    expect(items).toEqual(["build.yml", "deploy.yml●modified", "master: main.yml", "release: main.yml"]);
    fireEvent.click(screen.getByText("release: main.yml"));
    expect(onGo).toHaveBeenCalledWith("release:.github/workflows/main.yml");
  });
});
