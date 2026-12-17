import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * Click-through of the DAG editor against an in-memory fake of the Worker API (no GitHub, no session):
 * empty repo → reusable workflow → jobs, triggers, inputs, steps, env, comments → entry point → publish per branch.
 */
const O = "acme", R = "app", BASE = `/api/r/${O}/${R}`;
type Files = Record<string, string>;
type Fake = { heads: Record<string, string>; files: Record<string, Files>; publishes: { branch?: string; files: { path: string; content: string | null }[]; mode: string }[]; protect: Set<string> };

let n = 0;
const oid = () => (++n).toString(16).padStart(40, "0");

function fake(): Fake {
  return {
    heads: { ci: oid(), main: oid() },
    files: { ci: {}, main: { ".github/workflows/ci.yml": "name: ci\non: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n" } },
    publishes: [],
    protect: new Set(["main"]),
  };
}

async function mock(page: Page, f: Fake) {
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/**", async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    if (p === "/api/me") return json(route, { login: "bb", id: 1, name: null, avatar_url: "", appSlug: "gha-tomator" });
    if (p === BASE) return json(route, { full_name: `${O}/${R}`, default_branch: "main", permissions: { admin: true, push: true, pull: true }, private: true, html_url: "" });
    if (p === `${BASE}/branches`) return json(route, Object.entries(f.heads).map(([name, sha]) => ({ name, sha, protected: false })));
    if (p === `${BASE}/ci-tree`)
      return json(route, {
        baseHead: f.heads.ci,
        defaultBranch: "main",
        heads: f.heads,
        layout: null,
        skipped: [],
        files: Object.entries(f.files).flatMap(([branch, fs]) => Object.entries(fs).map(([path, text]) => ({ branch, path, text, oid: "x" }))),
      });
    if (p === "/api/actions/search")
      return json(route, { results: u.searchParams.get("q") === "setup node" ? [{ repo: "actions/setup-node", name: "Setup Node.js environment", description: "Setup a Node.js environment", verified: true, stars: 5000, url: "" }] : [] });
    if (p === "/api/actions/info") {
      const repo = u.searchParams.get("uses")!.split("@")[0]!;
      const inputs = repo === "actions/setup-node" ? [{ key: "node-version", required: true, description: "Version Spec" }, { key: "cache", required: false }] : [{ key: "fetch-depth", required: false, default: "1" }];
      return json(route, { repo, path: "", ref: "v5", version: "v5", tags: ["v5"], inputs });
    }
    if (p === `${BASE}/publish`) {
      const body = route.request().postDataJSON();
      const branch = body.branch ?? "ci";
      if (body.baseHead !== f.heads[branch]) return json(route, { error: "stale", message: "moved", head: f.heads[branch] }, 409);
      if (body.mode === "commit" && f.protect.has(branch)) return json(route, { error: "protected", message: "Changes must be made through a pull request." }, 409);
      f.publishes.push(body);
      if (body.mode === "pr") return json(route, { mode: "pr", url: "https://github.com/acme/app/pull/7", number: 7, branch: "ci-edit/bb-20261214T000000" });
      for (const x of body.files) {
        if (x.content === null) delete f.files[branch]![x.path];
        else f.files[branch]![x.path] = x.content;
      }
      f.heads[branch] = oid();
      return json(route, { mode: "commit", oid: f.heads[branch], url: "https://github.com/acme/app/commit/x" });
    }
    return json(route, { error: "not mocked", message: p }, 404);
  });
}

const job = (page: Page, branch: string, file: string, id: string) => page.getByTestId(`rf__node-${branch}:.github/workflows/${file}#${id}`);
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/editor-${name}.png`, fullPage: true });

test.use({ viewport: { width: 1600, height: 1000 } });

test("editor click-through: empty ci to two published branches", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("dialog", (d) => d.accept());
  const f = fake();
  await mock(page, f);
  await page.goto(`/${O}/${R}/editor`);
  await page.getByRole("button", { name: "Edit", exact: true }).click(); // DAG opens in View

  // empty ci: hints in the list, + Job disabled with a visible reason
  await expect(page.getByText(/No reusable workflows yet/)).toBeVisible();
  await expect(page.getByText("select a file to add a job to")).toBeVisible();
  await shot(page, "01-empty");

  // new reusable workflow
  await page.getByRole("button", { name: "+ Workflow" }).click();
  const dlg = page.getByRole("dialog", { name: "New workflow" });
  await dlg.getByPlaceholder("build.yml").fill("build.yml");
  await dlg.getByRole("button", { name: "Create" }).click();
  await expect(dlg).toBeHidden();
  await expect(job(page, "ci", "build.yml", "build")).toBeVisible();
  await shot(page, "02-new-ci");

  // delete the only job, then add one back into the empty jobs:
  await job(page, "ci", "build.yml", "build").click();
  await page.getByRole("complementary", { name: "Properties" }).getByRole("button", { name: "Delete job" }).click();
  await expect(page.getByText(/no jobs/)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "+ Job" }).click();
  await page.getByLabel("Job id").fill("compile");
  await page.getByRole("form", { name: /New job/ }).getByRole("button", { name: "Add" }).click();
  await expect(job(page, "ci", "build.yml", "compile")).toBeVisible();
  await page.getByRole("button", { name: "+ Job" }).click();
  await page.getByLabel("Job id").fill("test");
  await page.getByRole("form", { name: /New job/ }).getByRole("button", { name: "Add" }).click();
  await expect(job(page, "ci", "build.yml", "test")).toBeVisible();
  await shot(page, "03-jobs");

  // job panel: comment, env, steps
  const props = page.getByRole("complementary", { name: "Properties" });
  await job(page, "ci", "build.yml", "compile").click();
  await props.getByLabel("Job comment", { exact: true }).fill("compiles everything");
  await props.getByLabel("Job comment", { exact: true }).blur();
  await props.getByLabel("New env key").fill("GOFLAGS");
  await props.getByLabel("New env key").press("Enter");
  await props.getByLabel("env GOFLAGS", { exact: true }).fill("-mod=mod");
  await props.getByLabel("env GOFLAGS", { exact: true }).blur();
  await props.getByRole("button", { name: "+ uses step" }).click();
  await props.getByLabel("step 1 run", { exact: true }).fill("make build");
  await props.getByLabel("step 1 run", { exact: true }).blur();
  await props.getByLabel("Move step 2 up").click();
  await expect(props.getByLabel("step 1 uses", { exact: true })).toHaveValue("actions/checkout@v4");
  await shot(page, "04-job-panel");

  // Marketplace search on a uses step: pick → owner/repo@version + required inputs in `with`, inputs as key hints
  await props.getByRole("button", { name: "+ uses step" }).click();
  await props.getByLabel("Search action for step 3").click();
  await props.getByLabel("Search actions").fill("setup node");
  await expect(props.getByRole("button", { name: /Setup Node\.js environment/ })).toBeVisible();
  await props.getByRole("list", { name: "Action results" }).scrollIntoViewIfNeeded();
  await shot(page, "04a-action-search-open");
  await props.getByRole("button", { name: /Setup Node\.js environment/ }).click();
  await expect(props.getByLabel("step 3 uses", { exact: true })).toHaveValue("actions/setup-node@v5");
  await expect(props.getByLabel("step 3 with node-version", { exact: true })).toBeVisible();
  await expect(props.getByText("missing required")).toHaveCount(0);
  await props.getByLabel("step 3 with node-version", { exact: true }).fill("24");
  await props.getByLabel("step 3 with node-version", { exact: true }).blur();
  await expect(props.locator("datalist#kv-step\\ 3\\ with option")).toHaveCount(2);
  await props.getByLabel("step 3 with node-version", { exact: true }).scrollIntoViewIfNeeded();
  await shot(page, "04b-action-search");

  // file panel: triggers and inputs
  await page.getByRole("navigation", { name: "Workflow files" }).getByTitle("ci:.github/workflows/build.yml").click();
  await expect(props.getByRole("checkbox", { name: "workflow_call" })).toBeChecked();
  await props.getByLabel("New input name").fill("target");
  await props.getByLabel("New input name").press("Enter");
  await props.getByLabel("target type", { exact: true }).selectOption("boolean");
  await props.getByLabel("target comment", { exact: true }).fill("what to build");
  await props.getByLabel("target comment", { exact: true }).blur();
  await shot(page, "05-file-panel");

  // YAML tab reflects all of it
  await page.getByRole("tab", { name: "YAML" }).click();
  const yaml = page.locator(".cm-content");
  await expect(yaml).toContainText("# compiles everything");
  await expect(yaml).toContainText("GOFLAGS: -mod=mod");
  await expect(yaml).toContainText("uses: actions/setup-node@v5");
  await expect(yaml).toContainText("node-version: 24");
  await expect(yaml).toContainText("# what to build");
  await expect(yaml).toContainText("type: boolean");
  await shot(page, "06-yaml");
  await page.getByRole("tab", { name: "Graph" }).click();

  // entry point in main calling build.yml
  await page.getByRole("button", { name: "New workflow in main" }).click();
  await dlg.getByPlaceholder("checks.yml").fill("build.yml");
  await dlg.getByText("manual run").click();
  await dlg.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".react-flow__edge").filter({ hasText: "@ci" })).toHaveCount(1);
  await shot(page, "07-entry");

  // the called workflow's input shows up as missing in `with`
  await job(page, "main", "build.yml", "ci").click();
  await expect(props.getByText("missing required: target")).toHaveCount(0); // target isn't required
  await props.getByLabel("New with key").fill("target");
  await props.getByLabel("New with key").press("Enter");
  await props.getByLabel("with target", { exact: true }).fill("true");
  await props.getByLabel("with target", { exact: true }).blur();

  // publish: one section per branch
  await page.getByRole("button", { name: "Publish…" }).click();
  await expect(page.getByRole("heading", { name: "Publish to ci" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Publish to main" })).toBeVisible();
  await shot(page, "08-publish");
  const ci = page.getByRole("region", { name: "Publish to ci" });
  await expect(ci.getByRole("button", { name: "Write" })).toBeEnabled({ timeout: 15_000 });
  await ci.getByRole("button", { name: "Write" }).click();
  await expect(ci.getByText(/Committed/)).toBeVisible();
  expect(f.files.ci![".github/workflows/build.yml"]).toContain("# compiles everything");

  // main is protected: commit refused, PR offered, main edits survived the ci write
  const main = page.getByRole("region", { name: "Publish to main" });
  await expect(main.getByRole("button", { name: "Write" })).toBeEnabled({ timeout: 15_000 });
  await main.getByRole("button", { name: "Write" }).click();
  await main.getByRole("button", { name: "Open a pull request instead" }).click();
  await main.getByRole("button", { name: "Write" }).click();
  await expect(main.getByText(/pull request #7/)).toBeVisible();
  expect(f.publishes.at(-1)).toMatchObject({ branch: "main", mode: "pr" });
  await shot(page, "09-published");

  expect(errors).toEqual([]);
});

test("editor click-through: existing files, needs by drag, triggers on a string on:, delete and restore", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("dialog", (d) => d.accept());
  const f = fake();
  f.files.ci![".github/workflows/checks.yml"] = "# reusable checks\nname: checks\non: workflow_call\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make lint # fast\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make test\n";
  await mock(page, f);
  await page.goto(`/${O}/${R}/editor`);
  await page.getByRole("button", { name: "Edit", exact: true }).click(); // DAG opens in View
  const props = page.getByRole("complementary", { name: "Properties" });

  // needs by dragging lint → test
  const lint = job(page, "ci", "checks.yml", "lint"), tst = job(page, "ci", "checks.yml", "test");
  await expect(lint).toBeVisible();
  await lint.locator(".react-flow__handle-right").dragTo(tst.locator(".react-flow__handle-left"));
  await tst.click();
  await expect(props.getByRole("list", { name: "needs" })).toContainText("lint");

  // string on: of the entry file → triggers panel adds pull_request with branches
  await page.getByRole("navigation", { name: "Workflow files" }).getByTitle("main:.github/workflows/ci.yml").click();
  await expect(props.getByRole("checkbox", { name: "push" })).toBeChecked();
  await props.getByRole("checkbox", { name: "pull_request" }).check();
  await props.getByLabel("pull_request branches").fill("main, release");
  await props.getByLabel("pull_request branches").blur();
  await page.getByRole("tab", { name: "YAML" }).click();
  await expect(page.locator(".cm-content")).toContainText("pull_request:");
  await expect(page.locator(".cm-content")).toContainText("branches: [main, release]");
  await page.getByRole("tab", { name: "Graph" }).click();
  await shot(page, "10-entry-triggers");

  // delete the ci file (it's called from nowhere) and restore it
  await page.getByRole("navigation", { name: "Workflow files" }).getByTitle("ci:.github/workflows/checks.yml").click();
  await props.getByRole("button", { name: "Delete workflow" }).click();
  await expect(lint).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Workflow files" }).getByRole("button", { name: "restore" })).toBeVisible();
  await page.getByRole("button", { name: "Publish…" }).click();
  await expect(page.getByRole("region", { name: "Publish to ci" })).toContainText("deleted");
  // each section keeps its own mode
  await expect(page.getByRole("region", { name: "Publish to ci" }).getByRole("radio", { name: /Commit to ci/ })).toBeChecked();
  await expect(page.getByRole("region", { name: "Publish to main" }).getByRole("radio", { name: /Commit to main/ })).toBeChecked();
  await shot(page, "11-publish-delete");
  await page.getByRole("link", { name: "← Back to graph" }).click();
  await page.getByRole("navigation", { name: "Workflow files" }).getByRole("button", { name: "restore" }).click();
  await expect(lint).toBeVisible();
  // the comment and inline comment survived the needs edit
  await page.getByRole("tab", { name: "YAML" }).click();
  await page.getByRole("navigation", { name: "Workflow files" }).getByTitle("ci:.github/workflows/checks.yml").click();
  await expect(page.locator(".cm-content")).toContainText("# reusable checks");
  await expect(page.locator(".cm-content")).toContainText("make lint # fast");
  await expect(page.locator(".cm-content")).toContainText("needs: lint");

  expect(errors).toEqual([]);
});
