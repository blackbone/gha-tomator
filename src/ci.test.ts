import { describe, expect, it, vi } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import ci from "../.github/workflows/ci.yml?raw";
import pkg from "../package.json";
import lock from "../pnpm-lock.yaml?raw";
import { confirmedPreview, versionPlugin } from "../scripts/preview";

type Step = { id?: string; if?: string; "continue-on-error"?: boolean; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
const wf = parse(ci) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": string };
  jobs: Record<string, { "runs-on": string; steps: Step[] }>;
};
const steps = Object.values(wf.jobs).flatMap((j) => j.steps);

describe("CI workflow", () => {
  it("runs on push and pull_request with read-only contents", () => {
    expect(Object.keys(wf.on).sort()).toEqual(["pull_request", "push"]);
    expect(wf.on.push).toEqual({ branches: ["main"] });
    expect(wf.permissions).toEqual({ contents: "read" });
  });

  it("groups by ref and cancels only PR runs", () => {
    expect(wf.concurrency.group).toContain("github.ref");
    expect(wf.concurrency["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
  });

  it("checks out the triggering SHA-256 commit without persisting the token", () => {
    const checkout = steps[0]?.run ?? "";
    expect(checkout).toContain("git init -q --object-format=sha256");
    expect(checkout).toContain("--depth=50");
    expect(checkout).toContain('git checkout -q --detach "$GITHUB_SHA" ||');
    expect(checkout).not.toMatch(/git config|remote add/);
    expect(steps.some((s) => s.uses?.startsWith("actions/checkout@"))).toBe(false);
  });

  it("sets up pnpm from packageManager and Node 24", () => {
    const pinned = parseAllDocuments(lock)[0]?.getIn(["importers", ".", "packageManagerDependencies", "pnpm", "version"]);
    expect(pkg.packageManager).toBe(`pnpm@${pinned}`);
    const pnpm = steps.find((s) => s.uses?.startsWith("pnpm/action-setup@"));
    expect(pnpm?.with?.version).toBeUndefined();
    expect(steps.find((s) => s.uses?.startsWith("actions/setup-node@"))?.with?.["node-version"]).toBe(24);
  });

  it("installs, typechecks, tests, builds, runs Playwright, then the preview check, in order, without secrets or deploy", () => {
    expect(steps.slice(1).flatMap((s) => (s.run ? [s.run] : []))).toEqual([
      "pnpm i --frozen-lockfile",
      "pnpm typecheck",
      "pnpm test",
      "pnpm build",
      `echo "version=$(pnpm exec playwright --version | cut -d' ' -f2)" >> "$GITHUB_OUTPUT"`,
      "pnpm exec playwright install --with-deps chromium",
      "pnpm exec playwright install-deps chromium",
      "pnpm e2e",
      "node scripts/preview-url.mjs",
      "pnpm e2e",
    ]);
    expect(ci).not.toMatch(/secrets\.|deploy/i);
  });

  it("proves the checked-out commit with its own build; a preview failure never fails it", () => {
    const [own, viaPreview] = steps.filter((s) => s.run === "pnpm e2e");
    expect(own).toEqual({ run: "pnpm e2e" });
    expect(steps.indexOf(own!)).toBeLessThan(steps.findIndex((s) => s.uses?.startsWith("actions/upload-artifact@")));
    expect(viaPreview).toEqual({ if: "steps.preview.outputs.url", "continue-on-error": true, run: "pnpm e2e", env: { BASE_URL: "${{ steps.preview.outputs.url }}" } });
  });

  it("expects the preview at the PR head, not the merge SHA it checks out", () => {
    expect(steps.find((s) => s.run === "node scripts/preview-url.mjs")).toMatchObject({
      id: "preview",
      env: { PREVIEW_URL: "${{ vars.PREVIEW_URL }}", PREVIEW_SHA: "${{ github.event.pull_request.head.sha || github.sha }}" },
    });
  });

  it("caches browsers and keeps the report on failure", () => {
    const cache = steps.find((s) => s.uses?.startsWith("actions/cache@"));
    expect(cache?.with).toMatchObject({ path: "~/.cache/ms-playwright", key: "playwright-${{ runner.os }}-${{ steps.playwright.outputs.version }}" });
    expect(steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"))).toMatchObject({ if: "failure()" });
  });
});

describe("confirmedPreview", () => {
  const head = "a".repeat(64);
  const merge = "b".repeat(64);
  const url = "https://preview.example";
  const serving = (body: string, status = 200) => vi.fn<typeof fetch>(async () => new Response(body, { status }));

  it("skips an unset PREVIEW_URL without a request", async () => {
    const get = serving(head);
    expect(await confirmedPreview("", head, get)).toBeUndefined();
    expect(await confirmedPreview(undefined, head, get)).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
  });

  it("confirms a preview serving the expected SHA from /version.txt", async () => {
    const get = serving(`${head}\n`);
    expect(await confirmedPreview(url, head, get)).toBe(url);
    expect(String(get.mock.calls[0]?.[0])).toBe(`${url}/version.txt`);
  });

  it("rejects a lagging preview, the PR head standing in for the merge SHA, and an SPA fallback", async () => {
    expect(await confirmedPreview(url, head, serving(merge))).toBeUndefined();
    expect(await confirmedPreview(url, merge, serving(head))).toBeUndefined();
    expect(await confirmedPreview(url, head, serving("<!doctype html>"))).toBeUndefined();
    expect(await confirmedPreview(url, head, serving(head, 404))).toBeUndefined();
    expect(await confirmedPreview(url, "", serving(""))).toBeUndefined();
  });

  it("treats an unreachable preview as unconfirmed", async () => {
    expect(await confirmedPreview(url, head, vi.fn<typeof fetch>(async () => Promise.reject(new TypeError("fetch failed"))))).toBeUndefined();
  });
});

describe("versionPlugin", () => {
  const emitted = (sha: string | undefined) => {
    const emitFile = vi.fn(() => "");
    versionPlugin(sha).generateBundle.call({ emitFile });
    return emitFile.mock.calls;
  };

  it("writes the SHA to /version.txt, and nothing without one", () => {
    expect(emitted("a".repeat(64))).toEqual([[{ type: "asset", fileName: "version.txt", source: "a".repeat(64) }]]);
    expect(emitted(undefined)).toEqual([]);
    expect(emitted("")).toEqual([]);
  });

  it("applies only to the client build", () => {
    const { applyToEnvironment } = versionPlugin("x");
    expect(applyToEnvironment({ name: "client" })).toBe(true);
    expect(applyToEnvironment({ name: "gha-tomator" })).toBe(false);
  });
});
