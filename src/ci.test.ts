import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import ci from "../.github/workflows/ci.yml?raw";
import pkg from "../package.json";
import lock from "../pnpm-lock.yaml?raw";

type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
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

  it("installs, typechecks, tests and builds in order, without secrets or deploy", () => {
    expect(steps.slice(1).flatMap((s) => (s.run ? [s.run] : []))).toEqual(["pnpm i --frozen-lockfile", "pnpm typecheck", "pnpm test", "pnpm build"]);
    expect(ci).not.toMatch(/secrets\.|deploy/i);
  });
});
