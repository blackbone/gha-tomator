import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { cn } from "@/lib/utils";
import type { GroupNodeData, JobNodeData } from "./model";

const Badge = ({ children, warn }: { children: React.ReactNode; warn?: boolean }) => (
  <span className={cn("text-[10px] px-1.5 rounded border", warn ? "border-warn/60 text-warn" : "border-border text-fg-muted")}>{children}</span>
);

export function JobNode({ data, selected }: NodeProps<Node<JobNodeData>>) {
  const j = data.job;
  return (
    <div
      className={cn(
        "w-[220px] h-[72px] rounded-md border bg-panel px-2.5 py-1.5 flex flex-col gap-0.5 text-left",
        selected ? "border-accent" : "border-border",
        data.highlight && "border-bad ring-2 ring-bad/40",
        data.readonly && "opacity-90",
      )}
    >
      <Handle type="target" position={Position.Left} className="!bg-fg-muted !w-2 !h-2" isConnectable={!data.readonly} />
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="mono text-[12px] font-semibold truncate">{j.id}</span>
        {j.name && j.name !== j.id && <span className="text-[11px] text-fg-muted truncate">{j.name}</span>}
      </div>
      <div className="mono text-[11px] text-fg-muted truncate">{j.uses ? `uses ${j.uses.replace(/^.*\/(\.github\/workflows\/)/, "")}` : j.runsOn ? `runs-on ${j.runsOn}` : "—"}</div>
      <div className="flex gap-1 flex-wrap">
        {j.matrix && <Badge>{j.matrix.kind === "static" ? `matrix ×${j.matrix.size}` : "matrix (dynamic)"}</Badge>}
        {j.concurrency && <Badge>concurrency</Badge>}
        {j.if && <Badge>if</Badge>}
        {Object.keys(j.locked).length > 0 && <Badge warn>YAML only</Badge>}
      </div>
      <Handle type="source" position={Position.Right} className="!bg-fg-muted !w-2 !h-2" isConnectable={!data.readonly} />
    </div>
  );
}

export function GroupNode({ data }: NodeProps<Node<GroupNodeData>>) {
  return (
    <div className={cn("w-full h-full rounded-lg border", data.readonly ? "border-dashed border-border bg-bg-inset/60" : "border-border bg-bg/60")}>
      <Handle type="target" id="in" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <div className="px-3 py-2 flex items-center gap-2 text-[12px] border-b border-border-soft">
        <span className={cn("rounded px-1.5 border text-[11px]", data.readonly ? "border-border text-fg-muted" : "border-accent/60 text-accent")}>{data.branch}</span>
        <span className="mono font-semibold truncate">{data.label}</span>
        {data.readonly && <span className="text-fg-subtle">read-only</span>}
      </div>
      {data.error && <div className="px-3 py-2 text-[12px] text-bad">YAML error: {data.error}</div>}
      {!data.error && !data.jobs && <div className="px-3 py-2 text-[12px] text-fg-subtle">no jobs</div>}
    </div>
  );
}

export const nodeTypes = { job: JobNode, group: GroupNode };
