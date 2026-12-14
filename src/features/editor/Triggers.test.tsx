// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { normalizeOn, runNameMissing, Triggers } from "./Triggers";

describe("triggers", () => {
  it("normalizes on: forms", () => {
    expect(normalizeOn("push")).toEqual({ push: null });
    expect(normalizeOn(["push", "pull_request"])).toEqual({ push: null, pull_request: null });
    expect(normalizeOn({ push: { branches: ["m"] } })).toEqual({ push: { branches: ["m"] } });
    expect(normalizeOn(undefined)).toEqual({});
  });
  it("lists dispatch inputs missing from run-name", () => {
    const on = { workflow_dispatch: { inputs: { target: {}, debug: {} } } };
    expect(runNameMissing(on, "build ${{ inputs.target }}")).toEqual(["debug"]);
    expect(runNameMissing(on, undefined)).toEqual(["target", "debug"]);
    expect(runNameMissing("push")).toEqual([]);
  });
  it("toggles events, edits filters and adds inputs, keeping other events", () => {
    const onChange = vi.fn();
    const on = { push: { branches: ["master"] }, release: null };
    const { rerender } = render(<Triggers on={on} onChange={onChange} />);
    fireEvent.click(screen.getByLabelText("workflow_dispatch"));
    expect(onChange).toHaveBeenLastCalledWith({ push: { branches: ["master"] }, release: null, workflow_dispatch: null });
    const branches = screen.getByLabelText("push branches") as HTMLInputElement;
    branches.value = "master, release";
    fireEvent.blur(branches);
    expect(onChange).toHaveBeenLastCalledWith({ push: { branches: ["master", "release"] }, release: null });
    fireEvent.click(screen.getByLabelText("push"));
    expect(onChange).toHaveBeenLastCalledWith({ release: null });
    expect(screen.getByText("release")).toBeTruthy();
    rerender(<Triggers on={{ workflow_dispatch: null }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("New input name"), { target: { value: "target" } });
    fireEvent.click(screen.getByText("Add"));
    expect(onChange).toHaveBeenLastCalledWith({ workflow_dispatch: { inputs: { target: { type: "string" } } } });
  });
});

describe("trigger comments", () => {
  it("shows and commits comments of events and inputs", () => {
    const set = vi.fn();
    const get = (p: (string | number)[]) => (p.join("/") === "on/push" ? "on push" : "");
    render(<Triggers on={{ push: null, workflow_dispatch: { inputs: { t: { type: "string" } } } }} onChange={() => {}} comments={{ get, set }} />);
    const c = screen.getByLabelText("push comment") as HTMLTextAreaElement;
    expect(c.value).toBe("on push");
    c.value = "edited";
    fireEvent.blur(c);
    expect(set).toHaveBeenCalledWith(["on", "push"], "edited");
    const ic = screen.getByLabelText("t comment") as HTMLTextAreaElement;
    ic.value = "target";
    fireEvent.blur(ic);
    expect(set).toHaveBeenLastCalledWith(["on", "workflow_dispatch", "inputs", "t"], "target");
  });
});
