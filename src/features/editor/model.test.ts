import { describe, expect, it } from "vitest";
import type { CiFile } from "@shared/schemas";
import { buildGraph, fileLayout, type GroupNodeData, type JobNodeData, type Layout } from "./model";

const BUILD = `on: workflow_call
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: echo lint
  test:
    needs: lint
    runs-on: ubuntu-latest
    steps:
      - run: echo test
`;
const ENTRY = `on: push
jobs:
  call:
    uses: acme/app/.github/workflows/build.yml@ci
  other:
    uses: someone/else/.github/workflows/build.yml@ci
`;
const B = "ci:.github/workflows/build.yml";
const E = "master:.github/workflows/main.yml";

const file = (branch: string, path: string, text: string): CiFile => ({ branch, path, text, oid: "x" });
const files = (build = BUILD) => [file("ci", ".github/workflows/build.yml", build), file("master", ".github/workflows/main.yml", ENTRY)];
const graph = (fs = files(), layout: Layout | null = null, canWrite = true) => buildGraph(fs, layout, "acme", "app", new Set(), canWrite);
const node = (g: ReturnType<typeof graph>, id: string) => g.nodes.find((n) => n.id === id)!;

describe("buildGraph", () => {
  it("draws a dashed uses-edge from an entry job to the called ci file group only for this repo", () => {
    const uses = graph().edges.filter((e) => (e.data as { kind: string }).kind === "uses");
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ source: `${E}#call`, target: B, targetHandle: "in", label: "@ci" });
  });

  it("draws needs edges inside a file", () => {
    expect(graph().edges.find((e) => (e.data as { kind: string }).kind === "needs")).toMatchObject({ source: `${B}#lint`, target: `${B}#test` });
  });

  it("marks entry files and their jobs read-only and ci ones editable", () => {
    const g = graph();
    expect((node(g, E).data as GroupNodeData).readonly).toBe(true);
    expect((node(g, `${E}#call`).data as JobNodeData).readonly).toBe(true);
    expect(node(g, `${E}#call`).connectable).toBe(false);
    expect((node(g, B).data as GroupNodeData).readonly).toBe(false);
    expect((node(g, `${B}#lint`).data as JobNodeData).readonly).toBe(false);
  });

  it("makes ci jobs and arrows read-only without push permission", () => {
    const g = graph(files(), null, false);
    const lint = node(g, `${B}#lint`);
    expect(lint).toMatchObject({ connectable: false, deletable: false });
    expect((lint.data as JobNodeData).readonly).toBe(true);
    expect((node(g, B).data as GroupNodeData).readonly).toBe(false); // still drawn as a ci file
    const needs = g.edges.find((e) => e.source === `${B}#lint`)!;
    expect(needs).toMatchObject({ deletable: false, type: undefined });
    expect(graph().edges.find((e) => e.source === `${B}#lint`)).toMatchObject({ deletable: true, type: "needs" });
  });

  it("lays files out left to right: entry column, then ci column, files stacked within a column", () => {
    const fs = [...files(), file("ci", ".github/workflows/deploy.yml", BUILD), file("release", ".github/workflows/main.yml", ENTRY)];
    const g = graph(fs);
    const [build, deploy, main, release] = [B, "ci:.github/workflows/deploy.yml", E, "release:.github/workflows/main.yml"].map((id) => node(g, id));
    expect(main!.position.x).toBe(release!.position.x);
    expect(build!.position.x).toBe(deploy!.position.x);
    expect(main!.position.x).toBeLessThan(build!.position.x);
    expect(main!.position.x + (main!.style!.width as number)).toBeLessThan(build!.position.x);
    expect(release!.position.y).toBeGreaterThanOrEqual(main!.position.y + (main!.style!.height as number));
    expect(deploy!.position.y).toBeGreaterThanOrEqual(build!.position.y + (build!.style!.height as number));
    // jobs inside a file stay left to right
    expect(node(g, `${B}#lint`).position.x).toBeLessThan(node(g, `${B}#test`).position.x);
  });

  it("places pinned positions over the auto layout", () => {
    const auto = graph();
    const layout: Layout = { v: 1, groups: { [B]: { x: 900, y: 700 } }, nodes: { [`${B}#test`]: { x: 11, y: 22 } } };
    const g = graph(files(), layout);
    expect(node(g, B).position).toEqual({ x: 900, y: 700 });
    expect(node(g, `${B}#test`).position).toEqual({ x: 11, y: 22 });
    expect(node(g, `${B}#lint`).position).toEqual(node(auto, `${B}#lint`).position);
  });

  it("renders a file with a YAML error as a group with the error and no jobs, others still render", () => {
    const g = graph(files("jobs: [\n"));
    const d = node(g, B).data as GroupNodeData;
    expect(d.error).toBeTruthy();
    expect(d.jobs).toBe(0);
    expect(g.nodes.some((n) => n.parentId === B)).toBe(false);
    expect(node(g, `${E}#call`)).toBeDefined();
  });

  it("re-uses the parse and auto layout of an unchanged file when only positions move", () => {
    const a = graph();
    const b = graph(files(), { v: 1, groups: {}, nodes: { [`${B}#test`]: { x: 1, y: 2 } } });
    expect((node(b, `${B}#lint`).data as JobNodeData).job).toBe((node(a, `${B}#lint`).data as JobNodeData).job);
    expect(fileLayout(BUILD)).toBe(fileLayout(BUILD));
    expect(fileLayout(BUILD + "\n")).not.toBe(fileLayout(BUILD));
  });
});
