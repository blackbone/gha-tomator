import { useEffect, useRef } from "react";

/** WebMCP (docs/tech-plan.md §5.6): imperative browser tools plus typings for the declarative form attributes. */

export type JsonSchema = Record<string, unknown>;

export interface WebMcpTool {
  /** Unique across the page. */
  name: string;
  description: string;
  inputSchema: JsonSchema;
  /** Required by ToolManager; defaults to any object. */
  outputSchema?: JsonSchema;
  /** Validates its own arguments; resolves to a JSON-serializable result. */
  execute(input: Record<string, unknown>): Promise<unknown>;
}

type Registry = { registerTool(tool: object, options: { signal?: AbortSignal }): unknown };
type Register = (tool: WebMcpTool, signal?: AbortSignal) => unknown;

const has = (o: unknown): o is Registry => typeof (o as Registry | undefined)?.registerTool === "function";

/** First available API: document.modelContext, then window.toolManager, then older Chrome's navigator.modelContext. */
function registrar(): Register | null {
  const doc = (document as { modelContext?: unknown }).modelContext;
  if (has(doc)) return (t, signal) => doc.registerTool(t, { signal });
  const tm = (window as { toolManager?: unknown }).toolManager;
  if (has(tm)) {
    return ({ name, description, inputSchema, outputSchema = { type: "object" }, execute }, signal) =>
      tm.registerTool({ name, naturalLanguageProperties: { description, inputSchema, outputSchema }, execute }, { signal });
  }
  const nav = (navigator as { modelContext?: unknown }).modelContext;
  if (has(nav)) return (t, signal) => nav.registerTool(t, { signal });
  return null;
}

/** Registers each tool on its own: a missing API, a throw or a rejected promise never breaks the page or the other tools. */
export function registerTools(tools: WebMcpTool[], signal?: AbortSignal) {
  const register = registrar();
  if (!register || signal?.aborted) return;
  for (const t of tools) {
    const fail = (e: unknown) => console.warn(`WebMCP: ${t.name} not registered`, e);
    try {
      Promise.resolve(register(t, signal)).catch(fail);
    } catch (e) {
      fail(e);
    }
  }
}

/**
 * Registers the tools while the component is mounted and unregisters them (abort) on unmount.
 * execute always calls the latest render's tool, so it sees current query data without re-registering;
 * a change of names, descriptions or schemas re-registers the set.
 */
export function useWebMcpTools(tools: WebMcpTool[]) {
  const latest = useRef(tools);
  useEffect(() => {
    latest.current = tools;
  });
  const key = JSON.stringify(tools.map(({ name, description, inputSchema, outputSchema }) => [name, description, inputSchema, outputSchema]));
  useEffect(() => {
    const ac = new AbortController();
    const live = (t: WebMcpTool): WebMcpTool => ({ ...t, execute: (input) => (latest.current.find((x) => x.name === t.name) ?? t).execute(input) });
    registerTools(latest.current.map(live), ac.signal);
    return () => ac.abort();
  }, [key]);
}

// Declarative WebMCP attributes on the panel forms (React passes unknown lowercase attributes to the DOM).
// toolautosubmit stays untyped on purpose: the user always submits.
declare module "react" {
  interface FormHTMLAttributes<T> {
    toolname?: string;
    tooldescription?: string;
  }
  interface InputHTMLAttributes<T> {
    toolparamdescription?: string;
  }
  interface SelectHTMLAttributes<T> {
    toolparamdescription?: string;
  }
  interface TextareaHTMLAttributes<T> {
    toolparamdescription?: string;
  }
}
