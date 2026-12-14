import { useMemo, useState } from "react";
import { Background, Controls, MiniMap, ReactFlow, type OnBeforeDelete } from "@xyflow/react";
import type { CiTree } from "@shared/schemas";
import "@xyflow/react/dist/style.css";
import "./flow.css";
import { buildGraph, fileKey, splitNode } from "./model";
import { edgeTypes, nodeTypes } from "./nodes";
import { useEditor, writableBranches, type EditorStore } from "./store";
import { confirmDeleteJobs } from "./Toolbar";

const DELETE_KEYS = ["Delete", "Backspace"];

export function Canvas({ store, tree, owner, repo, canWrite }: { store: EditorStore; tree: CiTree; owner: string; repo: string; canWrite: boolean }) {
  const texts = useEditor(store, (s) => s.texts);
  const positions = useEditor(store, (s) => s.positions);
  const highlight = useEditor(store, (s) => s.highlight);
  const deleted = useEditor(store, (s) => s.deleted);
  const graph = useMemo(
    () => buildGraph(tree.files.filter((f) => !deleted.has(fileKey(f))).map((f) => ({ ...f, text: texts[fileKey(f)] ?? f.text })), positions, owner, repo, highlight, canWrite, writableBranches(tree)),
    [tree, texts, deleted, positions, highlight, owner, repo, canWrite],
  );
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
      deleteKeyCode={canWrite ? DELETE_KEYS : null}
      onNodeDragStop={(_, _node, dragged) => {
        for (const n of dragged) store.move(n.id, n.position.x, n.position.y);
      }}
      onNodeClick={(_, n) => store.select(n.parentId ? { fileKey: splitNode(n.id).fk, nodeId: n.id } : { fileKey: n.id })}
      onPaneClick={() => store.select({})}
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
