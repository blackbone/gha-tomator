import { describe, expect, it } from "vitest";
import { serverValidate } from "./ci";

const W = ".github/workflows/a.yml";

describe("serverValidate", () => {
  it("accepts a valid workflow and layout JSON", async () => {
    expect(await serverValidate(W, "on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n")).toBeNull();
    expect(await serverValidate(".github/ci-graph.json", '{"a":1}')).toBeNull();
  });

  it("rejects invalid JSON and YAML", async () => {
    expect(await serverValidate(".github/ci-graph.json", "{")).toBe(".github/ci-graph.json: invalid JSON");
    expect(await serverValidate(W, "on: [\n")).toMatch(/^\.github\/workflows\/a\.yml: /);
  });

  it("rejects schema errors with the line", async () => {
    expect(await serverValidate(W, "on: push\njobs:\n  a:\n    runs-on: {x: 1}\n    steps:\n      - run: echo\n")).toMatch(/^\.github\/workflows\/a\.yml:4: /);
  });

  it("rejects unknown needs and cycles", async () => {
    const job = (id: string, needs: string) => `  ${id}:\n    needs: ${needs}\n    runs-on: x\n    steps:\n      - run: echo\n`;
    expect(await serverValidate(W, `on: push\njobs:\n${job("a", "zz")}`)).toBe(`${W}: job a: needs unknown job zz`);
    expect(await serverValidate(W, `on: push\njobs:\n${job("a", "b")}${job("b", "a")}`)).toBe(`${W}: needs cycle: a → b → a`);
  });
});
