import { describe, expect, it, vi } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import ci from "../.github/workflows/ci.yml?raw";
import pkg from "../package.json";
import lock from "../pnpm-lock.yaml?raw";
import { confirmedPreview, versionPlugin } from "../scripts/preview";

const wf = parse(ci) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": string };
  jobs: Record<string, Record<string, unknown>>;
};

// main keeps only the thin entry point; the steps live in the reusable ci:.github/workflows/check.yml (not in this checkout).
describe("CI entry workflow", () => {
  it("runs on push to main and pull_request with read-only contents", () => {
    expect(Object.keys(wf.on).sort()).toEqual(["pull_request", "push"]);
    expect(wf.on.push).toEqual({ branches: ["main"] });
    expect(wf.permissions).toEqual({ contents: "read" });
  });

  it("groups by ref and cancels only PR runs", () => {
    expect(wf.concurrency.group).toContain("github.ref");
    expect(wf.concurrency["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
  });

  it("has one job, check, that only calls the reusable check workflow from ci, without secrets or deploy", () => {
    expect(wf.jobs).toEqual({ check: { uses: "blackbone/gha-tomator/.github/workflows/check.yml@ci" } });
    expect(ci).not.toMatch(/secrets|deploy/i);
  });

  it("pins pnpm in packageManager to the lockfile's version (pnpm/action-setup reads it)", () => {
    const pinned = parseAllDocuments(lock)[0]?.getIn(["importers", ".", "packageManagerDependencies", "pnpm", "version"]);
    expect(pkg.packageManager).toBe(`pnpm@${pinned}`);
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
