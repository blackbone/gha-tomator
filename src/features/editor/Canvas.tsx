import { useMemo, useState } from "react";
import { Background, Controls, MiniMap, ReactFlow } from "@xyflow/react";
import type { CiTree } from "@shared/schemas";
import "@xyflow/react/dist/style.css";
import "./flow.css";
import { buildGraph, fileKey, splitNode } from "./model";
import { nodeTypes } from "./nodes";
import { useEditor, type EditorStore } from "./store";

export function Canvas({ store, tree, owner, repo, canWrite }: { store: EditorStore; tree: CiTree; owner: string; repo: string; canWrite: boolean }) {
  const texts = useEditor(store, (s) => s.texts);
  const positions = useEditor(store, (s) => s.positions);
  const highlight = useEditor(store, (s) => s.highlight);
  const graph = useMemo(
    () => buildGraph(tree.files.map((f) => ({ ...f, text: texts[fileKey(f)] ?? f.text })), positions, owner, repo, highlight),
    [tree, texts, positions, highlight, owner, repo],
  );
  // Drag frames stay local; the store only gets the final position, which rebuilds the graph once.
  const [nodes, setNodes] = useState(graph.nodes);
  const [shown, setShown] = useState(graph);
  if (shown !== graph) {
    const sel = store.getState().selection.nodeId;
    setShown(graph);
    setNodes(sel ? graph.nodes.map((n) => (n.id === sel ? { ...n, selected: true } : n)) : graph.nodes);
  }

  return (
    <ReactFlow
      nodes={nodes}
      edges={graph.edges}
      nodeTypes={nodeTypes}
      onNodesChange={(changes) => setNodes((ns) => changes.applyTo(ns))}
      deleteKeyCode={null /* deletion must go through store.deleteJob (patches the YAML), not local node state */}
      onNodeDragStop={(_, _node, dragged) => {
        for (const n of dragged) store.move(n.id, n.position.x, n.position.y);
      }}
      onNodeClick={(_, n) => store.select(n.parentId ? { fileKey: splitNode(n.id).fk, nodeId: n.id } : { fileKey: n.id })}
      onPaneClick={() => store.select({})}
      nodesDraggable={canWrite}
      fitView
      minZoom={0.1}
    >
      <Background />
      <MiniMap pannable zoomable />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
