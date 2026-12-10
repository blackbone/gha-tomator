import { describe, expect, it } from "vitest";
import { authed, mockGitHub } from "./helpers";

const DISPATCH = "POST https://api.github.com/repos/octo/repo/actions/workflows/ci.yml/dispatches";
/** Strings are sent as the raw body; anything else as JSON. */
const dispatch = (body: unknown) => authed("/api/r/octo/repo/dispatch", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const ok = { workflow: "ci.yml", ref: "main", inputs: { name: "x", n: 2, dry: true } };

describe("POST /dispatch", () => {
  it.each([
    ["a bad workflow file name", { ...ok, workflow: "../ci.yml" }],
    ["an empty ref", { ...ok, ref: "" }],
    ["a non-scalar input", { ...ok, inputs: { a: { b: 1 } } }],
    ["more than 25 inputs", { ...ok, inputs: Object.fromEntries(Array.from({ length: 26 }, (_, i) => [`i${i}`, "v"])) }],
    ["a null body", null],
    ["an empty body", ""],
  ])("400 on %s, GitHub not called", async (_, body) => {
    const calls = mockGitHub({});
    const res = await dispatch(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad request" });
    expect(calls).toHaveLength(0);
  });

  it("sends string inputs with return_run_details and returns workflow_run_id", async () => {
    const calls = mockGitHub({ [DISPATCH]: () => Response.json({ workflow_run_id: 77, html_url: "h" }) });
    expect(await (await dispatch(ok)).json()).toEqual({ workflow_run_id: 77, html_url: "h" });
    expect(await calls[0]!.json()).toEqual({ ref: "main", inputs: { name: "x", n: "2", dry: "true" }, return_run_details: true });
  });

  it("falls back to the id in run_url", async () => {
    mockGitHub({ [DISPATCH]: () => Response.json({ run_url: "https://api.github.com/repos/octo/repo/actions/runs/123" }) });
    expect(await (await dispatch(ok)).json()).toMatchObject({ workflow_run_id: 123 });
  });

  it.each([
    ["a 204", () => new Response(null, { status: 204 })],
    ["a body without ids", () => Response.json({ html_url: "h" })],
  ])("null run id on %s", async (_, res) => {
    mockGitHub({ [DISPATCH]: res });
    expect(await (await dispatch(ok)).json()).toMatchObject({ workflow_run_id: null });
  });
});
