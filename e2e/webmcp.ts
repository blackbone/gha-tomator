/// <reference lib="dom" />
// The registry stub runs in the page, so this helper needs DOM types.
import type { Page } from "@playwright/test";

export type WebMcpApi = "document" | "toolManager" | "navigator";

type Stored = { name: string; description: string; inputSchema: unknown; outputSchema?: unknown; execute(input: unknown): Promise<unknown> };
declare global {
  interface Window {
    __webmcp: { tools: Map<string, Stored>; calls: number; reject: boolean };
  }
}

/**
 * Installs a WebMCP registry stub before page load (E9). Like the browser it refuses duplicate names
 * and drops a tool when its signal aborts. `reject` makes every registration promise reject.
 */
export async function stubWebMcp(page: Page, api: WebMcpApi = "document", { reject = false } = {}) {
  await page.addInitScript(([api, reject]) => {
    const state = (window.__webmcp = { tools: new Map(), calls: 0, reject });
    const registerTool = (raw: Record<string, unknown>, { signal }: { signal?: AbortSignal } = {}) => {
      state.calls++;
      if (state.reject) return Promise.reject(new Error("blocked"));
      const nl = raw.naturalLanguageProperties as Record<string, unknown> | undefined;
      const tool = { ...(nl ?? raw), name: raw.name, execute: raw.execute } as Stored;
      if (state.tools.has(tool.name)) return Promise.reject(new DOMException(`duplicate ${tool.name}`, "InvalidStateError"));
      state.tools.set(tool.name, tool);
      signal?.addEventListener("abort", () => state.tools.get(tool.name) === tool && state.tools.delete(tool.name));
      return Promise.resolve();
    };
    const target = api === "document" ? document : api === "toolManager" ? window : navigator;
    Object.defineProperty(target, api === "toolManager" ? "toolManager" : "modelContext", { value: { registerTool }, configurable: true });
  }, [api, reject] as const);
}

/** Names of the currently registered tools, sorted. */
export const toolNames = (page: Page) => page.evaluate(() => [...window.__webmcp.tools.keys()].sort());

/** Tool metadata without execute. */
export const toolInfo = (page: Page, name: string) =>
  page.evaluate((name) => {
    const t = window.__webmcp.tools.get(name);
    return t && { description: t.description, inputSchema: t.inputSchema, outputSchema: t.outputSchema };
  }, name);

/** Calls a registered tool as an agent would. */
export const callTool = (page: Page, name: string, input: Record<string, unknown> = {}) =>
  page.evaluate(([name, input]) => window.__webmcp.tools.get(name)!.execute(input), [name, input] as const);
