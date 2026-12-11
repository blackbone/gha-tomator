import { expect, test, type Page } from "@playwright/test";
import { api, configured, notConfigured, org, post, repos, stateOf } from "./support";

// Acceptance scenarios E1–E8 (docs/tech-plan.md §11) against the test org; E6 byte-for-byte and E7 are unit tests in shared/yaml/workflow.test.ts.
test.skip(!configured, notConfigured);

const BUILD = ".github/workflows/build.yml";
const CI_BUILD = `ci:${BUILD}`;

/** Actions → the fixture's `build` workflow → its Run workflow form. */
async function openRunForm(page: Page, repo: string) {
  await page.goto(`/${org}/${repo}/actions`);
  await page.getByTitle(BUILD, { exact: true }).click();
  await page.getByRole("button", { name: "Run workflow" }).click();
  return page.locator("form button[type=submit]");
}

const runId = async (page: Page) => {
  await page.waitForURL(/\/runs\/\d+$/, { timeout: 30_000 });
  return Number(page.url().split("/").pop());
};

async function ciTree(page: Page, repo: string) {
  const res = await page.request.get(api(repo, "/ci-tree"));
  await expect(res).toBeOK();
  return res.json() as Promise<{ baseHead: string; files: { branch: string; path: string; text: string }[] }>;
}

async function openEditor(page: Page, repo: string) {
  await page.goto(`/${org}/${repo}/editor`);
  await expect(page.getByRole("navigation", { name: "Workflow files" })).toBeVisible({ timeout: 30_000 });
}

for (const [u, own, other] of [["a", repos.a, repos.b], ["b", repos.b, repos.a]] as const) {
  test.describe(`as user ${u}`, () => {
    test.use({ storageState: stateOf(u) });
    test(`E1: sees only own private ${own}; a direct GET of ${other} is 404`, async ({ page }) => {
      await page.goto("/repos");
      await page.getByLabel("Search repositories").fill("e2e-");
      await expect(page.locator(`a[href="/${org}/${own}/actions"]`)).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(`a[href="/${org}/${other}/actions"]`)).toHaveCount(0);
      expect((await page.request.get(api(other))).status()).toBe(404);
    });
  });
}

test.describe("read-only user b", () => {
  test.use({ storageState: stateOf("b") });

  test("E2: run and publish are disabled; direct POSTs are refused by GitHub", async ({ page, baseURL }) => {
    const submit = await openRunForm(page, repos.readonly);
    await expect(submit).toBeDisabled();
    await expect(page.getByText("Write access required.")).toBeVisible();

    await openEditor(page, repos.readonly);
    await expect(page.getByText("Write access required: you can view the graph")).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish…" })).toBeDisabled();

    const dispatch = await post(page.request, baseURL!, api(repos.readonly, "/dispatch"), { workflow: "build.yml", ref: "master", inputs: { target: "linux" } });
    expect([403, 404]).toContain(dispatch.status());
    const tree = await ciTree(page, repos.readonly);
    const file = tree.files.find((f) => f.branch === "ci" && f.path === BUILD)!;
    const publish = await post(page.request, baseURL!, api(repos.readonly, "/publish"), { files: [{ path: BUILD, content: `${file.text}\n# e2e: must be refused\n` }], baseHead: tree.baseHead, mode: "commit", message: "e2e: must be refused" });
    expect([403, 404]).toContain(publish.status());
  });
});

test.describe("writer a on the shared repo", () => {
  test.use({ storageState: stateOf("a") });

  test("E3: a run status change shows without reload within 10 s", async ({ page }) => {
    test.setTimeout(300_000);
    await (await openRunForm(page, repos.shared)).click();
    const id = await runId(page);
    const pill = page.locator("h1 + span"); // StatusPill next to the run title
    await expect(pill).toHaveText(/^(queued|running|waiting|requested|pending)/, { timeout: 30_000 });
    // GitHub's own view of the run, polled beside the page: from the moment it completes, the open card has 10 s.
    await expect.poll(async () => ((await (await page.request.get(api(repos.shared, `/runs/${id}`))).json().catch(() => null)) as any)?.run?.status, { timeout: 240_000, intervals: [1000] }).toBe("completed");
    await expect(pill).toHaveText(/^success/, { timeout: 10_000 });
  });

  test("E4: two simultaneous runs each open their own run", async ({ page, context }) => {
    test.setTimeout(120_000);
    const pages = [page, await context.newPage()];
    const submits = await Promise.all(pages.map((p) => openRunForm(p, repos.shared)));
    await Promise.all(submits.map((s) => s.click()));
    const ids = await Promise.all(pages.map(runId));
    expect(ids[0]).not.toBe(ids[1]);
    for (const [i, p] of pages.entries()) await expect(p.getByText(`workflow_run_id ${ids[i]}`)).toBeVisible({ timeout: 60_000 });
  });

  test("E5: a stale publish is rejected with 409, B's commit stays, A's edits stay on screen", async ({ page, browser, baseURL }) => {
    test.setTimeout(120_000);
    await openEditor(page, repos.shared);

    const stamp = `e2e ${Date.now()}`;
    const b = await browser.newContext({ storageState: stateOf("b") });
    let oid: string;
    try {
      const bWrite = await post(b.request, baseURL!, api(repos.shared, "/publish"), {
        files: [{ path: ".github/workflows/e2e-stamp.yml", content: `# ${stamp}\non: workflow_call\njobs:\n  noop:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n` }],
        baseHead: (await ciTree(page, repos.shared)).baseHead,
        mode: "commit",
        message: `e2e: B moves ci (${stamp})`,
      });
      expect(bWrite.status()).toBe(200);
      ({ oid } = await bWrite.json());
    } finally {
      await b.close();
    }

    await page.getByRole("tab", { name: "YAML" }).click();
    await page.getByTitle(BUILD, { exact: true }).click();
    await page.getByLabel(CI_BUILD, { exact: true }).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(`\n# A ${stamp}\n`);
    await page.getByRole("button", { name: "Publish…" }).click();
    const publish = page.waitForResponse((r) => r.url().endsWith("/publish") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Write", exact: true }).click();
    expect((await publish).status()).toBe(409);
    await expect(page.getByText("Write rejected, edits kept.")).toBeVisible();
    await expect(page.getByText(`# A ${stamp}`).first()).toBeVisible();

    const after = await ciTree(page, repos.shared);
    expect(after.baseHead).toBe(oid);
    expect(after.files.find((f) => f.path === ".github/workflows/e2e-stamp.yml")?.text).toContain(stamp);
  });

  test("E6: without edits there is nothing to publish", async ({ page }) => {
    await openEditor(page, repos.shared);
    await expect(page.getByText("No changes", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish…" })).toBeDisabled();
  });

  test("E8: a cycle is rejected on the canvas and on the server", async ({ page, baseURL }) => {
    await openEditor(page, repos.shared);
    // build needs lint; an arrow build → lint would close the cycle
    const handle = async (job: string, side: "source" | "target") => (await page.locator(`.react-flow__node[data-id="${CI_BUILD}#${job}"] .react-flow__handle.${side}`).boundingBox())!;
    const from = await handle("build", "source"), to = await handle("lint", "target");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(page.getByRole("alert").filter({ hasText: "rejected: cycle" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish…" })).toBeDisabled();

    const cyclic = `on: workflow_call\njobs:\n  lint:\n    needs: build\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n  build:\n    needs: lint\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n`;
    const res = await post(page.request, baseURL!, api(repos.shared, "/publish"), { files: [{ path: BUILD, content: cyclic }], baseHead: (await ciTree(page, repos.shared)).baseHead, mode: "commit", message: "e2e: must be rejected" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("invalid");
  });
});
