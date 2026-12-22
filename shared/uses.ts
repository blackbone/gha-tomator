/** `owner/repo[/sub/path][@ref]` of a `uses`; null for local (`./x`) and `docker://` actions. */
export function splitAction(uses: string) {
  const m = /^([A-Za-z0-9][\w-]*)\/([\w.-]+)((?:\/[\w.-]+)*)(?:@([\w./-]+))?$/.exec(uses.trim());
  if (!m || [m[2], ...m[3]!.split("/").slice(1)].some((x) => x === "." || x === "..")) return null;
  return { owner: m[1]!, repo: m[2]!, path: m[3]!.slice(1), ref: m[4] };
}
