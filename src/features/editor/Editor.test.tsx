// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { CiTree } from "@shared/schemas";
import { Editor } from "./Editor";
import { FileList } from "./FileList";
import type { EditorStore } from "./store";
import type { Canvas as CanvasFn } from "./Canvas";

type CanvasProps = Parameters<typeof CanvasFn>[0];

const m = vi.hoisted(() => ({ api: vi.fn(), repo: {} as Record<string, unknown>, fitView: vi.fn(), store: null as null | EditorStore, parserFails: false, canvas: null as null | CanvasProps, branch: "" }));
vi.mock("@/api/client", async (orig) => ({ ...(await orig<object>()), api: m.api }));
vi.mock("@/features/repo", () => ({ useRepoParams: () => ({ owner: "acme", repo: "app", base: "/api/r/acme/app" }), useRepo: () => m.repo, useBranchParam: () => [m.branch, vi.fn()] }));
vi.mock("@/features/auth/auth", () => ({ useMe: () => ({ data: { login: "bb" } }) }));
// parserFails: the on-demand schema parser fails to load, so the publish screen must fall back to the cheap checks
vi.mock("@shared/yaml/validate", async (orig) => {
  const mod = await orig<typeof import("@shared/yaml/validate")>();
  return { ...mod, validateWorkflowFull: (...a: Parameters<typeof mod.validateWorkflowFull>) => (m.parserFails ? Promise.reject(new Error("chunk load failed")) : mod.validateWorkflowFull(...a)) };
});
vi.mock("@/components/Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
// the publish screen has no canvas: capture the workspace store where it is created
vi.mock("./store", async (orig) => {
  const mod = await orig<typeof import("./store")>();
  return { ...mod, createEditorStore: (...a: Parameters<typeof mod.createEditorStore>) => (m.store = mod.createEditorStore(...a)) };
});
// React Flow needs layout APIs happy-dom lacks; the graph itself is covered by model.test.ts.
vi.mock("./Canvas", () => ({
  Canvas: (p: CanvasProps) => {
    m.canvas = p;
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
const tree = (baseHead: string | null = HEAD): CiTree => ({ skipped: [], baseHead, defaultBranch: "master", layout: null, files });
const writable = { isPending: false, isError: false, data: { permissions: { push: true } } };

function show(path = "/acme/app/editor") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "/:owner/:repo/editor", element: <Editor />, children: [{ path: "publish", element: null }] }], { initialEntries: [path] });
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

/** The DAG opens in View: switch to Edit. */
const edit = async () => fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

beforeEach(() => {
  sessionStorage.clear();
  m.branch = "";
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

  it("empty repo: hints, creates a ci workflow and an entry point, publishes each branch separately", async () => {
    const empty: CiTree = { skipped: [], baseHead: HEAD, defaultBranch: "master", heads: { ci: HEAD, master: "m".repeat(40) }, layout: null, files: [] };
    m.api.mockResolvedValue(empty);
    const router = show();
    await edit();
    expect(await screen.findByText(/No workflows yet/)).toBeTruthy();
    expect(screen.getByText(/No reusable workflows yet/)).toBeTruthy();
    expect(screen.getByText(/No entry points/)).toBeTruthy();
    expect(screen.getByText("add a workflow first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+ Workflow in ci" }));
    const dlg = within(screen.getByRole("dialog"));
    fireEvent.change(dlg.getByPlaceholderText("build.yml"), { target: { value: "build.yml" } });
    fireEvent.click(dlg.getByText("Create"));
    fireEvent.click(screen.getByRole("button", { name: "New workflow in master" }));
    const dlg2 = within(screen.getByRole("dialog"));
    fireEvent.change(dlg2.getByPlaceholderText("checks.yml"), { target: { value: "checks.yml" } });
    fireEvent.click(dlg2.getByText("Create"));
    const text = m.store!.getState().texts["master:.github/workflows/checks.yml"]!;
    expect(text).toContain("uses: acme/app/.github/workflows/build.yml@ci");
    expect(m.store!.changedFiles().map((f) => `${f.branch}:${f.path}`)).toEqual(["ci:.github/workflows/build.yml", "master:.github/workflows/checks.yml"]);
    await act(() => router.navigate("/acme/app/editor/publish"));
    expect(await screen.findByText("Publish to ci")).toBeTruthy();
    expect(screen.getByText("Publish to master")).toBeTruthy();
  });

  it("creates the missing ci branch, then opens the editor", async () => {
    m.api.mockResolvedValueOnce(tree(null)).mockResolvedValueOnce({ ok: true });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Create ci branch" }));
    expect(await screen.findByText("Publish…")).toBeTruthy();
    expect(m.api).toHaveBeenCalledWith("/api/r/acme/app/ci-branch", { method: "POST" });
  });

  it("shows why the ci branch could not be created", async () => {
    const { ApiError } = await import("@/api/client");
    m.api.mockResolvedValueOnce(tree(null)).mockRejectedValueOnce(new ApiError(403, { message: "Resource not accessible" }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Create ci branch" }));
    expect(await screen.findByText(/Resource not accessible/)).toBeTruthy();
  });

  it("disables creating the ci branch without push permission", async () => {
    m.repo = { ...writable, data: { permissions: { push: false } } };
    m.api.mockResolvedValue(tree(null));
    show();
    expect((await screen.findByRole("button", { name: "Create ci branch" }) as HTMLButtonElement).disabled).toBe(true);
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
    fireEvent.click(await screen.findByTitle("release:.github/workflows/main.yml"));
    expect(m.fitView).toHaveBeenCalledWith({ nodes: [{ id: "release:.github/workflows/main.yml" }], padding: 0.2 });
    expect(m.store!.getState().selection).toEqual({ fileKey: "release:.github/workflows/main.yml" });
  });

  it("switches between the Graph and YAML tabs; going to a file in YAML shows that file", async () => {
    show();
    await edit();
    const yamlTab = await screen.findByRole("tab", { name: "YAML" });
    fireEvent.click(yamlTab);
    expect(yamlTab.getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("ci:.github/workflows/build.yml")).toBeTruthy();
    fireEvent.click(screen.getByTitle("release:.github/workflows/main.yml"));
    expect(screen.getByText("release:.github/workflows/main.yml")).toBeTruthy();
    expect(m.fitView).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
    expect(screen.queryByRole("region", { name: "Issues" })).toBeNull();
  });

  it("follows the ARIA tabs pattern: roving tabindex, arrow keys, labelled tabpanel", async () => {
    show();
    await edit();
    const graph = await screen.findByRole("tab", { name: "Graph" });
    const yaml = screen.getByRole("tab", { name: "YAML" });
    const panel = screen.getByRole("tabpanel");
    expect([graph.tabIndex, yaml.tabIndex]).toEqual([0, -1]);
    expect(yaml.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(graph.id);
    fireEvent.keyDown(graph, { key: "ArrowRight" });
    expect(yaml.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(yaml);
    expect([graph.tabIndex, yaml.tabIndex]).toEqual([-1, 0]);
    expect(panel.getAttribute("aria-labelledby")).toBe(yaml.id);
    fireEvent.keyDown(yaml, { key: "ArrowRight" });
    expect(graph.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(graph);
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

  it("lists the skipped files the tree could not load", async () => {
    m.api.mockResolvedValue({ ...tree(), skipped: ["ci:.github/workflows/big.yml", "master:.github/workflows/bin.yml"] });
    show();
    expect(await screen.findByText(/Could not load 2 files/)).toBeTruthy();
    expect(screen.getByText("ci:.github/workflows/big.yml")).toBeTruthy();
    expect(screen.getByText("master:.github/workflows/bin.yml")).toBeTruthy();
  });

  it("disables Publish when clean and shows the ci HEAD", async () => {
    show();
    await edit();
    expect(await screen.findByText("ci @ c1a07e4")).toBeTruthy();
    expect(screen.getByText("No changes")).toBeTruthy();
    expect(screen.getByText("+ Job")).toBeTruthy();
    expect((screen.getByText("Publish…") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Write access required/)).toBeNull();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it("counts restored edits, marks the file and publishes the changed files", async () => {
    const after = BUILD.replace("ubuntu-latest", "macos-latest");
    sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: HEAD, texts: { "ci:.github/workflows/build.yml": after } }));
    const router = show();
    expect(await screen.findByText("1 change in 1 file")).toBeTruthy();
    expect(screen.getByText("build.yml").parentElement!.textContent).toContain("modified");
    expect(m.store!.changedFiles()).toEqual([{ branch: "ci", path: ".github/workflows/build.yml", before: BUILD, after }]);
    fireEvent.click(screen.getByText("Publish…"));
    expect(router.state.location.pathname).toBe("/acme/app/editor/publish");
    expect(await screen.findByText("Publish to ci")).toBeTruthy();
  });

  it("Pin layout alone enables Publish with ci-graph.json, and a move while pinned updates it", async () => {
    show();
    await edit();
    fireEvent.click(screen.getByRole("button", { name: "Pin layout" }));
    expect(screen.getByText(/in 1 file$/)).toBeTruthy();
    const publish = screen.getByText("Publish…") as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    act(() => void m.store!.move("ci:.github/workflows/build.yml#lint", 500, 600));
    const sent = m.store!.changedFiles();
    expect(sent.map((f) => f.path)).toEqual([".github/ci-graph.json"]);
    expect(JSON.parse(sent[0]!.after!).nodes["ci:.github/workflows/build.yml#lint"]).toEqual({ x: 500, y: 600 });
  });
});

describe("DAG View", () => {
  const RUN = { id: 7, name: "main", display_title: "main", run_number: 42, run_attempt: 1, event: "push", status: "completed", conclusion: "success", head_branch: "master", head_sha: "abc1234def", path: ".github/workflows/main.yml", workflow_id: 1, check_suite_id: 1, created_at: "2026-12-01T00:00:00Z", run_started_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", html_url: "", head_commit: null, referenced_workflows: [] };

  it("opens in View: read-only graph with live state on the header branch, no editing controls, runs panel instead of Properties", async () => {
    m.branch = "release";
    show();
    const viewBtn = await screen.findByRole("button", { name: "View" });
    expect(viewBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Edit" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("No changes")).toBeTruthy();
    expect(screen.queryByText("+ Job")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: "New workflow in ci" })).toBeNull();
    expect(m.canvas).toMatchObject({ canWrite: false, view: { branch: "release" } });
    expect(screen.getByRole("complementary", { name: "Runs" }).textContent).toContain("Select a workflow or job to see its runs.");
    expect(screen.queryByRole("complementary", { name: "Properties" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(m.canvas).toMatchObject({ canWrite: true, view: undefined });
    expect(screen.getByText("+ Job")).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Properties" })).toBeTruthy();
  });

  it("a click on a frame lists its workflows' runs in the side panel; a row opens the run card", async () => {
    m.branch = "master";
    m.api.mockImplementation((path: string) => Promise.resolve(path.includes("/runs?") ? { runs: [RUN] } : tree()));
    show();
    await screen.findByRole("complementary", { name: "Runs" });
    act(() => m.canvas!.view!.onOpen(["main.yml"]));
    const panel = within(screen.getByRole("complementary", { name: "Runs" }));
    expect((await panel.findByRole("link", { name: "main #42" })).getAttribute("href")).toBe("/acme/app/runs/7");
    expect(m.api).toHaveBeenCalledWith("/api/r/acme/app/runs?per_page=30&workflow=main.yml&branch=master");
    act(() => m.canvas!.view!.onOpen([]));
    expect(panel.getByText("No entry workflow calls this file.")).toBeTruthy();
    act(() => m.canvas!.view!.onOpen(null));
    expect(panel.getByText("Select a workflow or job to see its runs.")).toBeTruthy();
  });
});

describe("Editor properties column", () => {
  const LINT = "ci:.github/workflows/build.yml#lint";
  const column = async () => {
    await edit();
    return within(await screen.findByRole("complementary", { name: "Properties" }));
  };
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
    expect(col.queryByText("Select a job to see its properties.")).toBeNull();
    fireEvent.change(runsOn, { target: { value: "macos-latest" } });
    fireEvent.blur(runsOn);
    expect(m.store!.getState().texts["ci:.github/workflows/build.yml"]).toContain("runs-on: macos-latest");
    expect(screen.getByText("1 change in 1 file")).toBeTruthy();
  });

  it("shows the decorative Tomator hint only while nothing is selected", async () => {
    show();
    await edit();
    const aside = await screen.findByRole("complementary", { name: "Properties" });
    const col = within(aside);
    const tomator = () => aside.querySelector('img[src="/tomator/tomator-editor.webp"]');
    const hint = () => col.queryByText("Select a job to see its properties.");
    // above the instructions, without a spoken label
    expect(tomator()?.getAttribute("alt")).toBe("");
    expect(col.queryByRole("img")).toBeNull();
    expect(hint()).toBeTruthy();
    expect(tomator()!.compareDocumentPosition(hint()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // a file
    act(() => m.store!.select({ fileKey: "ci:.github/workflows/build.yml" }));
    expect(col.getByText(".github/workflows/build.yml")).toBeTruthy();
    expect(tomator()).toBeNull();
    expect(hint()).toBeNull();
    // back to nothing
    act(() => m.store!.select({}));
    expect(tomator()).toBeTruthy();
    // a job
    selectLint();
    expect(col.getByLabelText("runs-on")).toBeTruthy();
    expect(tomator()).toBeNull();
    expect(hint()).toBeNull();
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

describe("Publish screen", () => {
  const B = "ci:.github/workflows/build.yml";
  const VALID = "on: workflow_call\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo lint\n";
  const EDITED = VALID.replace("echo lint", "echo edited");
  const NEW = "e90b3d2".padEnd(40, "0");
  const ciFiles = (build: string) => files.map((f) => (f.branch === "ci" ? { ...f, text: f.path.endsWith("build.yml") ? build : VALID } : f));
  const at = (head: string, build = VALID): CiTree => ({ ...tree(head), files: ciFiles(build) });
  let publish: ReturnType<typeof vi.fn<(body: unknown) => Promise<unknown>>>;
  let fresh: CiTree;

  beforeEach(() => {
    publish = vi.fn();
    fresh = at(HEAD);
    sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: HEAD, texts: { [B]: EDITED } }));
    m.api.mockImplementation((path: string, init?: { body?: unknown }) => {
      if (path.endsWith("/publish")) return publish(init?.body);
      if (path.endsWith("/ci-tree")) return Promise.resolve(fresh);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    // first ci-tree load: the editor's snapshot
    m.api.mockImplementationOnce(() => Promise.resolve(at(HEAD)));
  });
  const write = () => screen.getByRole("button", { name: /^Write/ }) as HTMLButtonElement;
  const open = async () => {
    show("/acme/app/editor/publish");
    await screen.findByText("Publish to ci");
    // The first full validation cold-loads the workflow parser, which can exceed waitFor's 1 s default on CI runners.
    await vi.waitFor(() => expect(screen.getAllByText(": passed")).toHaveLength(4), { timeout: 4000 });
  };

  it("shows the diff, passing validation, the default message and commits", async () => {
    const result = { mode: "commit", oid: NEW, url: "https://github.com/acme/app/commit/e90b3d2" };
    publish.mockResolvedValue(result);
    await open();
    expect(screen.getByTitle(HEAD).textContent).toBe("c1a07e4");
    expect(screen.getByText("+1")).toBeTruthy();
    expect(screen.getByText("−1")).toBeTruthy();
    expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("ci(build): update build.yml");
    expect(screen.getByText("as bb")).toBeTruthy();
    fresh = at(NEW, EDITED);
    fireEvent.click(write());
    expect((await screen.findByRole("link", { name: "e90b3d2" })).getAttribute("href")).toBe(result.url);
    expect(publish).toHaveBeenCalledWith({ files: [{ path: ".github/workflows/build.yml", content: EDITED }], baseHead: HEAD, mode: "commit", message: "ci(build): update build.yml" });
    expect(m.store!.getState().tree!.baseHead).toBe(NEW);
    expect(m.store!.dirty()).toBe(false);
    expect(sessionStorage.getItem("gk:editor:acme/app")).toBeNull();
    expect(write().disabled).toBe(true);
  });

  it("on 409 stale keeps edits, links the new commits and rebases onto the new head", async () => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValue(new ApiError(409, { error: "stale", message: "moved", head: NEW }));
    await open();
    fireEvent.click(write());
    expect(await screen.findByText(/Branch ci moved: c1a07e4 → e90b3d2\. Write rejected, edits kept\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: /New commits/ }).getAttribute("href")).toBe(`https://github.com/acme/app/compare/${HEAD}...${NEW}`);
    expect(write().disabled).toBe(true);
    const upstream = VALID.replace("on: workflow_call", "on:\n  workflow_call:");
    fresh = at(NEW, upstream);
    fireEvent.click(screen.getByRole("button", { name: "Rebase edits onto e90b3d2" }));
    await vi.waitFor(() => expect(m.store!.getState().tree!.baseHead).toBe(NEW));
    expect(m.store!.getState().texts[B]).toBe(upstream.replace("echo lint", "echo edited"));
    expect(screen.queryByText(/Branch ci moved/)).toBeNull();
    expect(screen.getByTitle(NEW).textContent).toBe("e90b3d2");
    await vi.waitFor(() => expect(write().disabled).toBe(false));
  });

  it("lists rebase conflicts and keeps the user's text", async () => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValue(new ApiError(409, { error: "stale", head: NEW }));
    await open();
    fireEvent.click(write());
    fresh = at(NEW, VALID.replace("echo lint", "echo theirs"));
    fireEvent.click(await screen.findByRole("button", { name: "Rebase edits onto e90b3d2" }));
    expect(await screen.findByText(/ci changed the same lines/)).toBeTruthy();
    expect(m.store!.getState().texts[B]).toBe(EDITED);
    // the kept text would revert the upstream change: no Write until it is changed or kept explicitly
    await vi.waitFor(() => expect(screen.getByText("Resolve the rebase conflicts first")).toBeTruthy());
    expect(write().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep my text" }));
    expect(screen.queryByText(/ci changed the same lines/)).toBeNull();
    await vi.waitFor(() => expect(write().disabled).toBe(false));
  });

  it("treats a conflict as resolved once its text changes", async () => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValue(new ApiError(409, { error: "stale", head: NEW }));
    await open();
    fireEvent.click(write());
    fresh = at(NEW, VALID.replace("echo lint", "echo theirs"));
    fireEvent.click(await screen.findByRole("button", { name: "Rebase edits onto e90b3d2" }));
    await screen.findByText(/ci changed the same lines/);
    act(() => void m.store!.setText(B, VALID.replace("echo lint", "echo merged")));
    expect(screen.queryByText(/ci changed the same lines/)).toBeNull();
    expect(screen.queryByText("Resolve the rebase conflicts first")).toBeNull();
  });

  const conflictOnRebase = async (upstream: CiTree) => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValue(new ApiError(409, { error: "stale", head: NEW }));
    const router = show("/acme/app/editor/publish");
    await screen.findByText("Publish to ci");
    await vi.waitFor(() => expect(write().disabled).toBe(false));
    fireEvent.click(write());
    fresh = upstream;
    fireEvent.click(await screen.findByRole("button", { name: "Rebase edits onto e90b3d2" }));
    await vi.waitFor(() => expect(m.store!.getState().tree!.baseHead).toBe(NEW));
    return router;
  };

  it("keeps an unresolved conflict across the graph, a new visit and another base move", async () => {
    const router = await conflictOnRebase(at(NEW, VALID.replace("echo lint", "echo theirs")));
    expect(await screen.findByText(/ci changed the same lines/)).toBeTruthy();
    // both versions stay available: upstream's as the diff base, the user's as the text
    expect(m.store!.getState().original[B]).toBe(VALID.replace("echo lint", "echo theirs"));
    expect(m.store!.getState().texts[B]).toBe(EDITED);

    fireEvent.click(screen.getByText("← Back to graph"));
    await screen.findByText("ci @ e90b3d2");
    await act(() => router.navigate("/acme/app/editor/publish"));
    expect(await screen.findByText(/ci changed the same lines/)).toBeTruthy();
    expect(write().disabled).toBe(true);

    // a new visit after ci moved again (upstream dropped its change): the edit is re-applied from the text it was made on, no file fetch
    cleanup();
    const NEWER = "f00d".padEnd(40, "0"), upstream = VALID.replace("on: workflow_call", "on:\n  workflow_call:");
    fresh = at(NEWER, upstream);
    m.api.mockImplementationOnce(() => Promise.resolve(at(NEWER, upstream)));
    show("/acme/app/editor/publish");
    expect(await screen.findByText(/restored from ci e90b3d2; ci is now at f00d000/)).toBeTruthy();
    expect(screen.getByText(/ci changed the same lines/)).toBeTruthy();
    expect(write().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Rebase edits onto f00d000" }));
    await vi.waitFor(() => expect(m.store!.getState().restoredFromOlderBase).toBe(false));
    expect(m.store!.getState().texts[B]).toBe(upstream.replace("echo lint", "echo edited"));
    expect(screen.queryByText(/ci changed the same lines/)).toBeNull();
    await vi.waitFor(() => expect(write().disabled).toBe(false));
    expect(publish).toHaveBeenCalledTimes(1); // only the rejected write
  });

  it("keeps an edit to a file another author deleted, through a new visit, until kept explicitly", async () => {
    const gone = { ...at(NEW), files: at(NEW).files.filter((f) => !(f.branch === "ci" && f.path.endsWith("build.yml"))) };
    await conflictOnRebase(gone);
    expect(await screen.findByText(/deleted in ci, will be created again/)).toBeTruthy();
    cleanup();
    m.api.mockImplementationOnce(() => Promise.resolve(gone));
    show("/acme/app/editor/publish");
    expect(await screen.findByText(/deleted in ci, will be created again/)).toBeTruthy();
    expect(m.store!.getState().texts[B]).toBe(EDITED);
    expect(write().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep my text" }));
    await vi.waitFor(() => expect(write().disabled).toBe(false));
    publish.mockResolvedValue({ mode: "commit", oid: NEW, url: "https://github.com/acme/app/commit/x" });
    fireEvent.click(write());
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ files: [{ path: ".github/workflows/build.yml", content: EDITED }], baseHead: NEW })));
  });

  const openRouted = async () => {
    const router = show("/acme/app/editor/publish");
    await screen.findByText("Publish to ci");
    await vi.waitFor(() => expect(screen.getAllByText(": passed")).toHaveLength(4));
    return router;
  };

  it("blocks leaving the screen (link and history) while a write runs", async () => {
    let finish!: (v: unknown) => void;
    publish.mockReturnValue(new Promise((r) => (finish = r)));
    const router = await openRouted();
    fireEvent.click(write());
    const back = screen.getByText("← Back to graph");
    expect(back.getAttribute("aria-disabled")).toBe("true");
    expect(back.className).toContain("pointer-events-none");
    await act(() => router.navigate("/acme/app/editor"));
    expect(router.state.location.pathname).toBe("/acme/app/editor/publish");
    fresh = at(NEW, EDITED);
    await act(async () => finish({ mode: "commit", oid: NEW, url: "https://github.com/acme/app/commit/e90b3d2" }));
    await vi.waitFor(() => expect(screen.getByText("← Back to graph").getAttribute("aria-disabled")).toBeNull());
    await act(() => router.navigate("/acme/app/editor"));
    expect(router.state.location.pathname).toBe("/acme/app/editor");
  });

  it("blocks leaving the screen while a rebase runs", async () => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValue(new ApiError(409, { error: "stale", head: NEW }));
    const router = await openRouted();
    fireEvent.click(write());
    const rebaseBtn = await screen.findByRole("button", { name: "Rebase edits onto e90b3d2" });
    let finish!: (t: CiTree) => void;
    m.api.mockImplementation(() => new Promise((r) => (finish = r)));
    fireEvent.click(rebaseBtn);
    await act(() => router.navigate("/acme/app/editor"));
    expect(router.state.location.pathname).toBe("/acme/app/editor/publish");
    await act(async () => finish(at(NEW)));
    await vi.waitFor(() => expect(m.store!.getState().tree!.baseHead).toBe(NEW));
    expect(m.store!.getState().texts[B]).toBe(EDITED);
  });

  it("drops the written edits even when reloading ci-tree fails", async () => {
    publish.mockResolvedValue({ mode: "pr", url: "https://github.com/acme/app/pull/7", number: 7, branch: "ci-edit/bb-1" });
    await open();
    m.api.mockImplementation((path: string, init?: { body?: unknown }) => (path.endsWith("/publish") ? publish(init?.body) : Promise.reject(new Error("reload failed"))));
    fireEvent.click(write());
    expect(await screen.findByText("reload failed")).toBeTruthy();
    expect(screen.getByRole("link", { name: "pull request #7" })).toBeTruthy();
    expect(sessionStorage.getItem("gk:editor:acme/app")).toBeNull();
    expect(m.store!.dirty()).toBe(false);
    expect(write().disabled).toBe(true);
  });

  it("on 409 protected offers a pull request and keeps the message", async () => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValueOnce(new ApiError(409, { error: "protected", message: "Changes must be made through a pull request." }));
    await open();
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "my message" } });
    fireEvent.click(write());
    expect(await screen.findByText(/Changes must be made through a pull request\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open a pull request instead" }));
    expect((screen.getByLabelText(/Pull request to ci/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("my message");
    publish.mockResolvedValue({ mode: "pr", url: "https://github.com/acme/app/pull/7", number: 7, branch: "ci-edit/bb-1" });
    fireEvent.click(write());
    expect((await screen.findByRole("link", { name: "pull request #7" })).getAttribute("href")).toBe("https://github.com/acme/app/pull/7");
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "pr", message: "my message" }));
  });

  it("on a network error says the outcome is unknown; reload with an unmoved ci allows a retry", async () => {
    publish.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    fireEvent.click(write());
    expect(await screen.findByText(/unknown whether the write went through/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload ci" }));
    await vi.waitFor(() => expect(screen.queryByText(/unknown whether/)).toBeNull());
    expect(write().disabled).toBe(false);
    expect(m.store!.getState().texts[B]).toBe(EDITED);
  });

  it("in PR mode keeps the unknown outcome and links open pull requests instead of a ci reload", async () => {
    publish.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    fireEvent.click(screen.getByLabelText(/Pull request to ci/));
    fireEvent.click(write());
    expect(await screen.findByText(/a pull request doesn't move ci/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open pull requests/ }).getAttribute("href")).toBe("https://github.com/acme/app/pulls");
    // a moved or unmoved ci says nothing about a PR: no Reload that could turn this into "rejected" or clear it
    expect(screen.queryByRole("button", { name: "Reload ci" })).toBeNull();
    // the outcome belongs to the PR that was sent, not to the radio picked afterwards
    fireEvent.click(screen.getByLabelText(/Commit to ci/));
    expect(screen.getByText(/a pull request doesn't move ci/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reload ci" })).toBeNull();
  });

  it("after a lost response treats a moved ci as stale", async () => {
    publish.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    fireEvent.click(write());
    await screen.findByText(/unknown whether the write went through/);
    fresh = at(NEW, EDITED);
    fireEvent.click(screen.getByRole("button", { name: "Reload ci" }));
    expect(await screen.findByText(/Branch ci moved: c1a07e4 → e90b3d2/)).toBeTruthy();
  });

  it("shows other errors with errorText and keeps edits", async () => {
    const { ApiError } = await import("@/api/client");
    publish.mockRejectedValue(new ApiError(403, { message: "Resource not accessible by integration" }));
    await open();
    fireEvent.click(write());
    expect(await screen.findByText(/Forbidden: Resource not accessible by integration/)).toBeTruthy();
    expect(write().disabled).toBe(false);
  });

  it("blocks Write on validation errors and without push permission", async () => {
    sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: HEAD, texts: { [B]: VALID.replace("    runs-on", "    needs: ghost\n    runs-on") } }));
    show("/acme/app/editor/publish");
    expect(await screen.findByText(/needs unknown job ghost/)).toBeTruthy();
    expect(write().disabled).toBe(true);
    cleanup();
    m.repo = { isPending: false, isError: false, data: { permissions: { push: false } } };
    m.api.mockImplementationOnce(() => Promise.resolve(at(HEAD)));
    show("/acme/app/editor/publish");
    expect(await screen.findByText(/Push permission on acme\/app required/)).toBeTruthy();
  });

  it("blocks Write on a workflow schema error the cheap checks miss, with its line", async () => {
    sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: HEAD, texts: { [B]: VALID.replace("    runs-on", "    foo: 1\n    runs-on") } }));
    show("/acme/app/editor/publish");
    expect(await screen.findByText(".github/workflows/build.yml:4: Unexpected value 'foo'")).toBeTruthy();
    expect(write().disabled).toBe(true);
  });

  it("falls back to the cheap checks when the schema parser fails to load, still blocking Write", async () => {
    m.parserFails = true;
    try {
      // only the cheap check words a missing runs-on this way (the schema says "Required property is missing"), so this proves the fallback ran
      sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: HEAD, texts: { [B]: VALID.replace("    runs-on: ubuntu-latest\n", "") } }));
      show("/acme/app/editor/publish");
      expect(await screen.findByText(/job lint: needs runs-on or uses/)).toBeTruthy();
      expect(write().disabled).toBe(true);
    } finally {
      m.parserFails = false;
    }
  });

  it("asks to rebase edits restored from an older ci before Write, using the files as they were there", async () => {
    const OLD = "a".repeat(40);
    sessionStorage.setItem("gk:editor:acme/app", JSON.stringify({ baseHead: OLD, texts: { [B]: EDITED } }));
    const current = VALID.replace("on: workflow_call", "on:\n  workflow_call:");
    m.api.mockReset();
    m.api.mockImplementation((path: string) =>
      Promise.resolve(path.includes("/file?") ? { text: VALID } : at(HEAD, current)),
    );
    show("/acme/app/editor/publish");
    expect(await screen.findByText(/restored from ci aaaaaaa; ci is now at c1a07e4/)).toBeTruthy();
    expect(write().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Rebase edits onto c1a07e4" }));
    await vi.waitFor(() => expect(m.store!.getState().restoredFromOlderBase).toBe(false));
    expect(m.api).toHaveBeenCalledWith(`/api/r/acme/app/file?path=.github%2Fworkflows%2Fbuild.yml&ref=${OLD}`);
    expect(m.store!.getState().texts[B]).toBe(current.replace("echo lint", "echo edited"));
  });

  it("goes back to the graph", async () => {
    await open();
    fireEvent.click(screen.getByText("← Back to graph"));
    expect(await screen.findByText("ci @ c1a07e4")).toBeTruthy();
    expect(m.store!.getState().texts[B]).toBe(EDITED);
  });
});

describe("FileList", () => {
  it("lists ci files first, then entry points per branch, and goes to a file on click", () => {
    const onGo = vi.fn();
    render(<FileList files={files} changed={new Set(["ci:.github/workflows/deploy.yml"])} onGo={onGo} />);
    const items = screen.getAllByRole("button").map((b) => b.textContent);
    expect(items).toEqual(["build.yml", "deploy.yml●modified", "main.yml", "main.yml"]);
    fireEvent.click(screen.getByTitle("release:.github/workflows/main.yml"));
    expect(onGo).toHaveBeenCalledWith("release:.github/workflows/main.yml");
  });
});
