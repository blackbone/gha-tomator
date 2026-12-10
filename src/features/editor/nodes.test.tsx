// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Position, type EdgeProps } from "@xyflow/react";
import { NeedsEdge } from "./nodes";

const m = vi.hoisted(() => ({ deleteElements: vi.fn() }));
// The label layer is a portal owned by a mounted <ReactFlow>; render it in place.
vi.mock("@xyflow/react", async (orig) => ({
  ...(await orig<object>()),
  useReactFlow: () => ({ deleteElements: m.deleteElements }),
  EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) => children,
}));

const props = (p: Partial<EdgeProps> = {}) =>
  ({ id: "needs:a->b", source: "a", target: "b", sourceX: 0, sourceY: 0, targetX: 100, targetY: 0, sourcePosition: Position.Right, targetPosition: Position.Left, ...p }) as EdgeProps;
const show = (p?: Partial<EdgeProps>) => render(<svg><NeedsEdge {...props(p)} /></svg>);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NeedsEdge", () => {
  it("deletes itself through React Flow (and so onBeforeDelete) from the ×", () => {
    show();
    fireEvent.click(screen.getByLabelText("Remove needs"));
    expect(m.deleteElements).toHaveBeenCalledWith({ edges: [{ id: "needs:a->b" }] });
  });

  it("shows the × on hover or selection only", () => {
    const { container } = show();
    const x = screen.getByLabelText("Remove needs");
    expect(x.className).toContain("opacity-0");
    fireEvent.mouseEnter(container.querySelector("g")!);
    expect(x.className).not.toContain("opacity-0");
    cleanup();
    show({ selected: true });
    expect(screen.getByLabelText("Remove needs").className).not.toContain("opacity-0");
  });

  it("has no × when not deletable", () => {
    show({ deletable: false });
    expect(screen.queryByLabelText("Remove needs")).toBeNull();
  });
});
