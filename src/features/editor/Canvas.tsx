import { useMemo, useState } from "react";
import { Background, Controls, MiniMap, ReactFlow, type OnBeforeDelete } from "@xyflow/react";
import type { CiTree } from "@shared/schemas";
import "@xyflow/react/dist/style.css";
import "./flow.css";
import { entryNames, liveState, useLastRuns, workflowsOf } from "./live";
import { buildGraph, ciPathsOf, externalUses, fileKey, repoJobScope, splitNode, type JobNodeData } from "./model";
import { edgeTypes, nodeTypes } from "./nodes";
import { useEditor, writableBranches, type EditorStore } from "./store";
import { confirmDeleteJobs } from "./Toolbar";

const DELETE_KEYS = ["Delete", "Backspace"];

/** `view`: DAG View, the read-only graph with live run state; a click on a frame or job opens its workflows' runs, the pane closes them (null). */
export type CanvasView = { branch: string; onOpen: (workflows: string[] | null) => void };

export function Canvas({ store, tree, owner, repo, canWrite, view }: { store: EditorStore; tree: CiTree; owner: string; repo: string; canWrite: boolean; view?: CanvasView }) {
  const texts = useEditor(store, (s) => s.texts);
  const positions = useEditor(store, (s) => s.positions);
  const highlight = useEditor(store, (s) => s.highlight);
  const deleted = useEditor(store, (s) => s.deleted);
  // an external graph is open on top: keys must not delete the hidden selection
  const covered = useEditor(store, (s) => s.external.length > 0);
  const ciPaths = useMemo(() => ciPathsOf(tree.files), [tree]);
  const built = useMemo(
    () => buildGraph(tree.files.filter((f) => !deleted.has(fileKey(f))).map((f) => ({ ...f, text: texts[fileKey(f)] ?? f.text })), positions, owner, repo, highlight, canWrite, writableBranches(tree)),
    [tree, texts, deleted, positions, highlight, owner, repo, canWrite],
  );
  const viewing = !!view;
  const names = useMemo(() => (viewing ? entryNames(built.nodes) : []), [viewing, built]);
  const last = useLastRuns(owner, repo, names, view?.branch ?? "");
  const graph = useMemo(() => {
    if (!last.size) return built;
    const live = liveState(built.nodes, built.edges, last);
    return { ...built, nodes: built.nodes.map((n) => (live.has(n.id) ? { ...n, data: { ...n.data, live: live.get(n.id) } } : n)) };
  }, [built, last]);
  // Drag frames stay local; the store only gets the final position, which rebuilds the graph once.
  const [nodes, setNodes] = useState(graph.nodes);
  const [edges, setEdges] = useState(graph.edges); // local so edge selection (Delete key) sticks
  const [shown, setShown] = useState(graph);
  if (shown !== graph) {
    const sel = store.getState().selection.nodeId;
    setShown(graph);
    setEdges(graph.edges);
    setNodes(sel ? graph.nodes.map((n) => (n.id === sel ? { ...n, selected: true } : n)) : graph.nodes);
  }

  // Every deletion (keys, the edge's ×) goes through the store, which patches the YAML and rebuilds the graph:
  // React Flow never removes elements locally. Edges of deleted jobs (React Flow adds them) go with the jobs.
  const onBeforeDelete: OnBeforeDelete = async ({ nodes: ns, edges }) => {
    const jobs = new Set(ns.filter((n) => n.type === "job").map((n) => n.id));
    for (const e of edges) if (e.type === "needs" && !jobs.has(e.source) && !jobs.has(e.target)) store.disconnect(e.source, e.target);
    if (jobs.size) confirmDeleteJobs(store, [...jobs]);
    return false;
  };

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={(changes) => setNodes((ns) => changes.applyTo(ns))}
      onEdgesChange={(changes) => setEdges((es) => changes.applyTo(es))}
      onConnect={(c) => store.connect(c.source, c.target)}
      onBeforeDelete={onBeforeDelete}
      deleteKeyCode={canWrite && !covered ? DELETE_KEYS : null}
      onNodeDragStop={(_, _node, dragged) => {
        for (const n of dragged) store.move(n.id, n.position.x, n.position.y);
      }}
      onNodeClick={(_, n) => {
        const fk = n.parentId ? splitNode(n.id).fk : n.id;
        store.select(n.parentId ? { fileKey: fk, nodeId: n.id } : { fileKey: fk });
        view?.onOpen(workflowsOf(built.nodes, built.edges, fk));
      }}
      onNodeDoubleClick={(_, n) => {
        if (n.type !== "job") return;
        const { job, fk } = n.data as JobNodeData;
        if (externalUses(job.uses, owner, repo, ciPaths)) store.openExternal({ uses: job.uses!, scope: repoJobScope(store.getState().texts, owner, repo, fk, job) });
      }}
      onPaneClick={() => {
        store.select({});
        view?.onOpen(null);
      }}
      nodesDraggable={canWrite}
      nodesConnectable={canWrite}
      fitView
      minZoom={0.1}
    >
      <Background />
      <MiniMap pannable zoomable />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
