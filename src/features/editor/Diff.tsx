import { memo } from "react";
import { structuredPatch } from "diff";
import { cn } from "@/lib/utils";

/** Memoized: the publish screen re-renders on every keystroke in the commit message. */
export const Diff = memo(function Diff({ path, before, after }: { path: string; before: string; after: string | null }) {
  const p = structuredPatch(path, path, before, after ?? "", "", "", { context: 3 });
  const count = (c: string) => p.hunks.reduce((n, h) => n + h.lines.filter((l) => l[0] === c).length, 0);
  return (
    <div className="border border-border rounded-md overflow-hidden">
      <div className="px-3 py-1.5 bg-panel border-b border-border mono text-[12px] flex gap-2">
        <span className="font-semibold">{path}</span>
        {after === null && <span className="text-bad">deleted</span>}
        {!before && after !== null && <span className="text-ok">new</span>}
        <span className="ml-auto text-ok">+{count("+")}</span>
        <span className="text-bad">−{count("-")}</span>
      </div>
      <pre className="m-0 text-[12px] leading-5 mono overflow-x-auto">
        {p.hunks.map((h, i) => (
          <div key={i}>
            <div className="px-3 bg-accent/10 text-fg-muted">@@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@</div>
            {h.lines.map((l, k) => (
              <div key={k} className={cn("px-3 whitespace-pre", l[0] === "+" ? "bg-ok/15 text-ok" : l[0] === "-" ? "bg-bad/15 text-bad" : l[0] === "\\" ? "text-fg-subtle" : "")}>
                {l || " "}
              </div>
            ))}
          </div>
        ))}
      </pre>
    </div>
  );
});
