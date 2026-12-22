import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, Position, useReactFlow, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import { cn, short } from "@/lib/utils";
import { liveCls } from "./live";
import type { GroupNodeData, JobNodeData, StepNodeData } from "./model";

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
        liveCls(data.live),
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
    <div className={cn("w-full h-full rounded-lg border", data.readonly || data.entry ? "border-dashed border-border bg-bg-inset/60" : "border-border bg-bg/60", liveCls(data.live))}>
      <Handle type="target" id="in" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <div className="px-3 py-2 flex items-center gap-2 text-[12px] border-b border-border-soft">
        <span className={cn("rounded px-1.5 border text-[11px]", data.readonly ? "border-border text-fg-muted" : "border-accent/60 text-accent")}>{data.branch}</span>
        <span className="mono font-semibold truncate">{data.label}</span>
        {data.readonly ? <span className="text-fg-subtle shrink-0 whitespace-nowrap">read-only</span> : data.entry && <span className="text-fg-subtle shrink-0 whitespace-nowrap">entry point</span>}
        {data.live?.run && (
          <span className="ml-auto mono text-[11px] text-fg-muted shrink-0 whitespace-nowrap" title={data.live.run.head_sha}>
            #{data.live.run.run_number} · {data.live.run.head_branch} · {short(data.live.run.head_sha, 7)}
          </span>
        )}
      </div>
      {data.info && <div className="px-3 h-6 leading-6 mono text-[11px] text-fg-muted truncate border-b border-border-soft" title={data.info}>{data.info}</div>}
      {data.error && <div className="px-3 py-2 text-[12px] text-bad">YAML error: {data.error}</div>}
      {!data.error && !data.jobs && <div className="px-3 py-2 text-[12px] text-fg-subtle">no jobs{!data.readonly && ": select this file and use + Job"}</div>}
    </div>
  );
}

/** Composite action step (name or id, `uses` or the first `run` line, `if` badge) or a JavaScript/Docker action. */
export function StepNode({ data, selected }: NodeProps<Node<StepNodeData>>) {
  return (
    <div className={cn("w-[220px] h-[72px] rounded-md border bg-panel px-2.5 py-1.5 flex flex-col gap-0.5 text-left", selected ? "border-accent" : "border-border", liveCls(data.live))}>
      <Handle type="target" position={Position.Left} className="!bg-fg-muted !w-2 !h-2" isConnectable={false} />
      <span className="mono text-[12px] font-semibold truncate">{data.title}</span>
      <span className="mono text-[11px] text-fg-muted truncate" title={data.sub}>{data.sub || "—"}</span>
      <div className="flex gap-1 flex-wrap">{data.if && <Badge>if</Badge>}</div>
      <Handle type="source" position={Position.Right} className="!bg-fg-muted !w-2 !h-2" isConnectable={false} />
    </div>
  );
}

export const nodeTypes = { job: JobNode, group: GroupNode, step: StepNode };

/** Editable `needs` arrow (model.ts uses this type only for deletable edges): × at the midpoint on hover/selection deletes it through the canvas' `onBeforeDelete`. */
export function NeedsEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, selected }: EdgeProps) {
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const [hover, setHover] = useState(false);
  const { deleteElements } = useReactFlow();
  return (
    <>
      <g onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <BaseEdge path={path} markerEnd={markerEnd} interactionWidth={16} />
      </g>
      <EdgeLabelRenderer>
        <button
          type="button"
          aria-label="Remove needs"
          title="Remove needs"
          className={cn("nodrag nopan absolute pointer-events-auto w-4 h-4 leading-none rounded-full border border-border bg-panel text-[11px] text-fg-muted hover:text-bad hover:border-bad", !selected && !hover && "opacity-0 focus:opacity-100")}
          style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          onClick={() => void deleteElements({ edges: [{ id }] })}
        >
          ×
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

export const edgeTypes = { needs: NeedsEdge };
