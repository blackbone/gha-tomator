/** `owner/repo[/sub/path][@ref]` of a `uses`; null for local (`./x`) and `docker://` actions. */
export function splitAction(uses: string) {
  const m = /^([A-Za-z0-9][\w-]*)\/([\w.-]+)((?:\/[\w.-]+)*)(?:@([\w./-]+))?$/.exec(uses.trim());
  if (!m || [m[2], ...m[3]!.split("/").slice(1)].some((x) => x === "." || x === "..")) return null;
  return { owner: m[1]!, repo: m[2]!, path: m[3]!.slice(1), ref: m[4] };
}

export type ActionInput = { key: string; required: boolean; default?: string; description?: string };

/** `inputs:` map of an action.yml or `on.workflow_call` as a list (non-objects give none). */
export function inputList(ins: unknown): ActionInput[] {
  if (!ins || typeof ins !== "object" || Array.isArray(ins)) return [];
  return Object.entries(ins as Record<string, any>).map(([key, v]) => ({
    key,
    required: v?.required === true || v?.required === "true",
    ...(v?.default !== undefined && v?.default !== null && { default: String(v.default) }),
    ...(typeof v?.description === "string" && { description: v.description.trim() }),
  }));
}
