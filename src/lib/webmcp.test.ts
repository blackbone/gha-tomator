// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { registerTools, useWebMcpTools, type WebMcpTool } from "./webmcp";

const tool = (name: string, execute: WebMcpTool["execute"] = async () => name): WebMcpTool => ({ name, description: `${name} tool`, inputSchema: { type: "object" }, execute });
const registry = (impl: (tool: object, opts: { signal?: AbortSignal }) => unknown = () => Promise.resolve()) => ({ registerTool: vi.fn(impl) });
const set = (target: object, key: string, value: unknown) => Object.defineProperty(target, key, { value, configurable: true });

afterEach(() => {
  cleanup();
  for (const [t, k] of [[document, "modelContext"], [window, "toolManager"], [navigator, "modelContext"]] as const) delete (t as unknown as Record<string, unknown>)[k];
  vi.restoreAllMocks();
});

describe("registerTools", () => {
  it("prefers document.modelContext and passes the signal", () => {
    const doc = registry(), tm = registry(), nav = registry();
    set(document, "modelContext", doc);
    set(window, "toolManager", tm);
    set(navigator, "modelContext", nav);
    const ac = new AbortController();
    registerTools([tool("a")], ac.signal);
    expect(doc.registerTool).toHaveBeenCalledWith(expect.objectContaining({ name: "a", description: "a tool" }), { signal: ac.signal });
    expect(tm.registerTool).not.toHaveBeenCalled();
    expect(nav.registerTool).not.toHaveBeenCalled();
  });

  it("nests description and schemas under naturalLanguageProperties for ToolManager", () => {
    const tm = registry(), nav = registry();
    set(window, "toolManager", tm);
    set(navigator, "modelContext", nav);
    registerTools([tool("a")]);
    expect(tm.registerTool).toHaveBeenCalledWith(
      { name: "a", naturalLanguageProperties: { description: "a tool", inputSchema: { type: "object" }, outputSchema: { type: "object" } }, execute: expect.any(Function) },
      { signal: undefined },
    );
    expect(nav.registerTool).not.toHaveBeenCalled();
  });

  it("falls back to navigator.modelContext", () => {
    const nav = registry();
    set(navigator, "modelContext", nav);
    registerTools([tool("a")]);
    expect(nav.registerTool).toHaveBeenCalledOnce();
  });

  it("isolates throws and rejections and ignores unsupported browsers", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => registerTools([tool("a")])).not.toThrow();
    const doc = registry((t) => {
      const name = (t as WebMcpTool).name;
      if (name === "a") throw new Error("dup");
      return name === "b" ? Promise.reject(new Error("no")) : Promise.resolve();
    });
    set(document, "modelContext", doc);
    registerTools([tool("a"), tool("b"), tool("c")]);
    expect(doc.registerTool).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  });

  it("skips an already aborted signal", () => {
    const doc = registry();
    set(document, "modelContext", doc);
    registerTools([tool("a")], AbortSignal.abort());
    expect(doc.registerTool).not.toHaveBeenCalled();
  });
});

describe("useWebMcpTools", () => {
  it("aborts on unmount, calls the latest execute and re-registers only when the contract changes", async () => {
    const doc = registry();
    set(document, "modelContext", doc);
    const first = vi.fn(async () => 1), second = vi.fn(async () => 2);
    const { rerender, unmount } = renderHook(({ tools }) => useWebMcpTools(tools), { initialProps: { tools: [tool("a", first)] } });
    expect(doc.registerTool).toHaveBeenCalledOnce();
    const [registered, { signal }] = doc.registerTool.mock.calls[0] as [WebMcpTool, { signal: AbortSignal }];

    rerender({ tools: [tool("a", second)] });
    expect(doc.registerTool).toHaveBeenCalledOnce();
    expect(await registered.execute({})).toBe(2);
    expect(first).not.toHaveBeenCalled();

    rerender({ tools: [{ ...tool("a", second), description: "changed" }] });
    expect(signal.aborted).toBe(true);
    expect(doc.registerTool).toHaveBeenCalledTimes(2);

    unmount();
    expect((doc.registerTool.mock.calls[1]![1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  });
});
