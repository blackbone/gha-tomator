import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { gh } from "../gh";
import { DispatchBody, type DispatchResult } from "../../shared/schemas";
import { writeLimit } from "../guard";

export const write = new Hono<HonoEnv>()
  .post("/dispatch", writeLimit, async (c) => {
    const p = DispatchBody.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: "bad request", issues: p.error.issues }, 400);
    const { workflow, ref, inputs } = p.data;
    const r = await gh<any>(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/actions/workflows/${encodeURIComponent(String(workflow))}/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, String(v)])), return_run_details: true }),
    });
    const id = r?.workflow_run_id ?? Number(/\/runs\/(\d+)/.exec(r?.run_url ?? "")?.[1]) ?? null;
    return c.json<DispatchResult>({ workflow_run_id: Number.isFinite(id) && id ? id : null, run_url: r?.run_url, html_url: r?.html_url });
  });
