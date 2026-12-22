import { expect, test, type Page, type Route } from "@playwright/test";
import { callTool, stubWebMcp, toolInfo, toolNames, type WebMcpApi } from "./webmcp";

test("get_panel_help is discoverable and callable while /api/me is pending, without starting sign-in", async ({ page }) => {
  await stubWebMcp(page);
  let release!: () => void;
  const pending = new Promise<void>((r) => (release = r));
  await page.route("**/api/me", async (route) => {
    await pending;
    await route.fulfill({ status: 401, json: { error: "unauthorized" } });
  });
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));

  await page.goto("/");
  await expect(page.getByText("Loading…")).toBeVisible();
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help"]);
  const help = (await callTool(page, "get_panel_help")) as Record<string, string>;
  expect(help.about).toContain("gha-tomator");
  expect(help.signIn).toContain("Sign in with GitHub");
  expect(help.navigation).toContain("/{owner}/{repo}/actions");
  expect(JSON.stringify(help)).not.toMatch(/token|cookie/i);
  expect(requests.some((p) => p.startsWith("/auth/"))).toBe(false);
  await expect(page).toHaveURL("/");

  release();
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  expect(await toolNames(page)).toEqual(["get_panel_help"]);
});

for (const api of ["toolManager", "navigator"] satisfies WebMcpApi[]) {
  test(`registers through the ${api} fallback`, async ({ page }) => {
    await stubWebMcp(page, api);
    await page.goto("/");
    await expect.poll(() => toolNames(page)).toEqual(["get_panel_help"]);
    expect((await toolInfo(page, "get_panel_help"))?.outputSchema).toMatchObject({ type: "object" });
    expect(await callTool(page, "get_panel_help")).toHaveProperty("about");
  });
}

test("a rejected registration or an unsupported browser leaves the panel usable", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await stubWebMcp(page, "document", { reject: true });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  expect(await page.evaluate(() => window.__webmcp.calls)).toBe(1);

  const bare = await page.context().newPage();
  bare.on("pageerror", (e) => errors.push(e));
  await bare.goto("/");
  await expect(bare.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  expect(errors).toEqual([]);
});

/** Signed-in fake of the Worker API (as in editor.spec.ts): one org with 7 repos over 2 pages, acme/app with two workflows. */
const BASE = "/api/r/acme/app";
type Fake = { expired: boolean; me: Promise<void>; runsQs: string[]; dispatches: unknown[]; warnings: string[] };

const repoItem = (name: string) => ({ id: name.length, name, full_name: `acme/${name}`, owner: "acme", private: false, permissions: { admin: false, push: true, pull: true }, default_branch: "main", pushed_at: null, archived: false });
const run = (id: number, branch: string) => ({
  id, name: "CI", display_title: `run ${id}`, run_number: id, run_attempt: 1, event: "push", status: "completed", conclusion: "success", head_branch: branch, head_sha: "a".repeat(40),
  path: ".github/workflows/ci.yml", workflow_id: 1, check_suite_id: 1, created_at: "2026-12-01T00:00:00Z", run_started_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", html_url: "", actor: "bb", head_commit: null, referenced_workflows: [],
});
const CI_MAIN = "name: CI\non:\n  push:\n  workflow_dispatch:\n    inputs:\n      target:\n        description: Deploy target\n        type: choice\n        options: [staging, prod]\n      debug:\n        type: boolean\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n";
const CI_DEV = "name: CI\non:\n  workflow_dispatch:\n    inputs:\n      ref:\n        description: Tag to deploy\n        required: true\n      count:\n        type: number\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n";

async function signedIn(page: Page, f: Partial<Fake> = {}) {
  const fake: Fake = { expired: false, me: Promise.resolve(), runsQs: [], dispatches: [], warnings: [], ...f };
  await stubWebMcp(page);
  // a duplicate registration (e.g. on remount) is refused by the stub and logged by registerTools
  page.on("console", (m) => m.text().startsWith("WebMCP:") && fake.warnings.push(m.text()));
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/**", async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    if (fake.expired) return json(route, { error: "unauthorized" }, 401);
    if (p === "/api/me") return fake.me.then(() => json(route, { login: "bb", id: 1, name: null, avatar_url: "", appSlug: "gha-tomator" }));
    if (p === "/api/installations") return json(route, { total: 1, installations: [{ id: 10, account: { id: 2, login: "acme", type: "Organization", avatar_url: "" }, repository_selection: "all", html_url: "" }] });
    if (p === "/api/installations/10/repos")
      return json(route, { total: 7, repos: u.searchParams.get("page") === "2" ? ["yak", "zeta"].map(repoItem) : ["app", "api", "web", "docs", "site"].map(repoItem) });
    if (p.endsWith("/last-run")) return json(route, null);
    if (p === BASE) return json(route, { full_name: "acme/app", default_branch: "main", permissions: { admin: false, push: true, pull: true }, private: false, html_url: "" });
    if (p === `${BASE}/branches`) return json(route, ["main", "dev"].map((name) => ({ name, sha: "b".repeat(40), protected: false })));
    if (p === `${BASE}/workflows`)
      return json(route, {
        default_branch: "main",
        workflows: [
          { id: 1, name: "CI", path: ".github/workflows/ci.yml", state: "active", html_url: "", dispatchable: true },
          { id: 2, name: "Old", path: ".github/workflows/old.yml", state: "disabled_manually", html_url: "", dispatchable: false },
        ],
      });
    if (p === `${BASE}/runs`) {
      fake.runsQs.push(u.search);
      const branch = u.searchParams.get("branch");
      return json(route, { runs: branch === "dev" ? [run(202, "dev")] : [run(101, "main"), run(102, "main")] });
    }
    if (p === `${BASE}/file`) return json(route, { text: u.searchParams.get("ref") === "dev" ? CI_DEV : CI_MAIN, sha: "x" });
    if (p === `${BASE}/dispatch`) {
      fake.dispatches.push(route.request().postDataJSON());
      return json(route, { workflow_run_id: null });
    }
    if (p === `${BASE}/ci-tree`) return json(route, { baseHead: "c".repeat(40), defaultBranch: "main", heads: { ci: "c".repeat(40), main: "d".repeat(40) }, layout: null, skipped: [], files: [] });
    return json(route, { error: "not mocked", message: p }, 404);
  });
  return fake;
}

/** Declarative tool metadata of a form: toolname, tooldescription and its named controls with their descriptions. */
const formTool = (page: Page, toolname: string) =>
  page.locator(`form[toolname="${toolname}"]`).evaluate((form: HTMLFormElement) => ({
    description: form.getAttribute("tooldescription"),
    autosubmit: form.hasAttribute("toolautosubmit"),
    params: [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input[name], select[name], textarea[name]")].map((el) => [el.name, (el as HTMLInputElement).type === "radio" ? el.value : el.tagName.toLowerCase(), !!el.getAttribute("toolparamdescription")] as const),
  }));

test("picker tools: discovery before /api/me, search across pages, navigation only to listed repos", async ({ page }) => {
  let release!: () => void;
  const fake = await signedIn(page, { me: new Promise<void>((r) => (release = r)) });
  await page.goto("/");
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help"]);
  expect(await callTool(page, "get_panel_help")).toHaveProperty("navigation");
  release();
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help", "open_actions", "search_repositories"]);

  // zeta is on page 2: not on screen until a search loads it
  await expect(callTool(page, "open_actions", { repository: "acme/zeta" })).rejects.toThrow(/not listed/);
  for (const repository of ["../evil", "https://evil.example/x/y", "acme/zeta/runs", 42]) await expect(callTool(page, "open_actions", { repository })).rejects.toThrow(/owner\/name/);
  await expect(callTool(page, "search_repositories", { query: "  " })).rejects.toThrow(/blank/);

  const found = (await callTool(page, "search_repositories", { query: "ZET" })) as { complete: boolean; repositories: { repository: string; access: string }[] };
  expect(found).toMatchObject({ complete: true, total: 1, repositories: [{ repository: "acme/zeta", access: "write" }] });
  await expect(page.getByPlaceholder(/search/i)).toHaveValue("ZET");
  expect(await callTool(page, "search_repositories", { query: "nothing-like-this" })).toMatchObject({ complete: true, total: 0, repositories: [] });

  await callTool(page, "search_repositories", { query: "app" });
  expect(await callTool(page, "open_actions", { repository: "acme/app" })).toEqual({ repository: "acme/app", path: "/acme/app/actions" });
  await expect(page).toHaveURL("/acme/app/actions");
  // leaving the picker removes its tools; Actions adds its own
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help", "list_runs", "list_workflows", "open_run"]);
  expect(fake.warnings).toEqual([]);
});

test("Actions tools: filters follow the screen, open_run only to listed runs, expiry leaves only public help", async ({ page }) => {
  const fake = await signedIn(page);
  await page.goto("/acme/app/actions");
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help", "list_runs", "list_workflows", "open_run"]);

  expect(await callTool(page, "list_workflows")).toEqual({ state: "ok", workflows: [{ id: 1, name: "CI", path: ".github/workflows/ci.yml", dispatchable: true, selected: false }] });
  await expect(callTool(page, "list_runs", { workflow_id: 2 })).rejects.toThrow(/not an active workflow/);
  await expect(callTool(page, "list_runs", { branch: "nope" })).rejects.toThrow(/Unknown branch/);
  await expect(callTool(page, "list_runs", { head_sha: "xyz" })).rejects.toThrow(/head_sha/);
  await expect(page).toHaveURL("/acme/app/actions");

  const dev = (await callTool(page, "list_runs", { workflow_id: 1, branch: "dev" })) as { state: string; runs: { id: number }[] };
  expect(dev).toMatchObject({ state: "ok", filters: { workflow_id: 1, branch: "dev" }, runs: [{ id: 202, url: "/acme/app/runs/202" }] });
  await expect(page).toHaveURL(/workflow=1/);
  await expect(page).toHaveURL(/branch=dev/);
  await expect(page.getByRole("heading", { name: "CI" })).toBeVisible();
  expect(fake.runsQs.some((q) => q.includes("branch=dev"))).toBe(true);

  // the commit SHA form is a declarative tool; filling it changes nothing until the user submits
  expect(await formTool(page, "filter_runs_by_commit")).toEqual({ description: expect.any(String), autosubmit: false, params: [["sha", "input", true]] });
  await page.locator('form[toolname="filter_runs_by_commit"] [name="sha"]').fill("abcdef1");
  await expect(page).not.toHaveURL(/sha=/);

  await expect(callTool(page, "open_run", { run_id: 101 })).rejects.toThrow(/not in the listed runs/);
  expect(await callTool(page, "open_run", { run_id: 202 })).toEqual({ opened: "/acme/app/runs/202" });
  await expect(page).toHaveURL("/acme/app/runs/202");
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help"]);

  await page.goBack();
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help", "list_runs", "list_workflows", "open_run"]);
  expect(fake.warnings).toEqual([]);
  fake.expired = true;
  expect(await callTool(page, "list_runs", { status: "failure" })).toMatchObject({ state: "error" });
  await expect(page.getByText(/session has expired/)).toBeVisible();
  await expect.poll(() => toolNames(page)).toEqual(["get_panel_help"]);
});

test("run_workflow form: branch separate from workflow inputs, fields follow the branch, no dispatch before the user submits", async ({ page }) => {
  const fake = await signedIn(page);
  await page.goto("/acme/app/actions?workflow=1");
  await page.getByRole("button", { name: "Run workflow" }).click();
  const form = page.locator('form[toolname="run_workflow"]');
  await expect(form.locator('[name="inputs.target"]')).toBeVisible();
  expect(await formTool(page, "run_workflow")).toEqual({
    description: expect.stringContaining("filling alone never starts a run"),
    autosubmit: false,
    params: [["ref", "select", true], ["inputs.target", "select", true], ["inputs.debug", "input", true]],
  });

  await form.locator('[name="inputs.target"]').selectOption("prod");
  await form.locator('[name="inputs.debug"]').check();
  await form.locator('[name="ref"]').selectOption("dev");
  await expect(form.locator('[name="inputs.ref"]')).toBeVisible();
  expect((await formTool(page, "run_workflow")).params).toEqual([["ref", "select", true], ["inputs.ref", "input", true], ["inputs.count", "input", true]]);
  const submit = form.getByRole("button", { name: "Run workflow" });
  await expect(submit).toBeDisabled(); // inputs.ref is required
  await form.locator('[name="inputs.ref"]').fill("v1.2.0");
  await form.locator('[name="inputs.count"]').fill("3");
  await page.waitForTimeout(300);
  expect(fake.dispatches).toEqual([]);

  await submit.click();
  await expect.poll(() => fake.dispatches).toEqual([{ workflow: 1, ref: "dev", inputs: { ref: "v1.2.0", count: "3" } }]);
});

test("editor forms: new_workflow and add_job expose their visible fields and stay local until submitted", async ({ page }) => {
  await signedIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/acme/app/editor");
  await page.getByRole("button", { name: "Edit", exact: true }).click(); // DAG opens in View
  await page.getByRole("button", { name: "+ Workflow", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "New workflow" });
  const jobs = page.locator('[data-testid^="rf__node-ci:.github/workflows/build.yml#"]');
  const plain = [["branch", "select", true], ["file", "input", true], ["name", "input", true]];
  expect(await formTool(page, "new_workflow")).toEqual({ description: expect.stringContaining("clicks Create"), autosubmit: false, params: plain });

  // an entry branch adds the trigger radios (one name, distinct values) and the called workflow
  await dlg.locator('[name="branch"]').selectOption("main");
  expect((await formTool(page, "new_workflow")).params).toEqual([...plain, ["trigger", "push", true], ["trigger", "manual", true], ["calls", "select", true]]);
  await dlg.locator('[name="branch"]').selectOption("ci");
  await dlg.locator('[name="file"]').fill("build.yml");
  await page.waitForTimeout(300);
  await expect(jobs).toHaveCount(0);
  await dlg.getByRole("button", { name: "Create" }).click();
  await expect(dlg).toBeHidden();
  await expect(jobs).toHaveCount(1);

  await page.getByRole("button", { name: "+ Job" }).click();
  expect(await formTool(page, "add_job")).toEqual({ description: expect.stringContaining("clicks Add"), autosubmit: false, params: [["id", "input", true], ["uses", "select", true], ["runsOn", "input", true]] });
  const form = page.locator('form[toolname="add_job"]');
  await form.locator('[name="id"]').fill("test");
  await form.locator('[name="uses"]').selectOption(".github/workflows/build.yml");
  expect((await formTool(page, "add_job")).params).toEqual([["id", "input", true], ["uses", "select", true]]);
  await page.waitForTimeout(300);
  await expect(jobs).toHaveCount(1);
  await form.getByRole("button", { name: "Add" }).click();
  await expect(jobs).toHaveCount(2);
});
