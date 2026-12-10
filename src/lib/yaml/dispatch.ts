import { parse } from "yaml";

export type InputType = "string" | "boolean" | "choice" | "number" | "environment";
export type DispatchInput = { name: string; type: InputType; required: boolean; default?: string | number | boolean; description?: string; options?: string[] };

/** Inputs of `on.workflow_dispatch` from a workflow file text. null = no workflow_dispatch trigger. */
export function dispatchInputs(text: string): { inputs: DispatchInput[]; runName?: string } | null {
  const doc = parse(text) as any;
  const on = doc?.on ?? doc?.true; // YAML 1.1 parsers turn `on` into true; `yaml` (1.2) does not, but be safe
  const has = on === "workflow_dispatch" || (Array.isArray(on) && on.includes("workflow_dispatch")) || (on && typeof on === "object" && "workflow_dispatch" in on);
  if (!has) return null;
  const raw = (on && typeof on === "object" && !Array.isArray(on) ? on.workflow_dispatch?.inputs : null) ?? {};
  const inputs = Object.entries<any>(raw).map(([name, d]) => ({
    name,
    type: (["string", "boolean", "choice", "number", "environment"].includes(d?.type) ? d.type : "string") as InputType,
    required: !!d?.required,
    default: d?.default,
    description: d?.description,
    options: Array.isArray(d?.options) ? d.options.map(String) : undefined,
  }));
  return { inputs, runName: typeof doc?.["run-name"] === "string" ? doc["run-name"] : undefined };
}
