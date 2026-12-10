import { Hono } from "hono";
import { unzipSync, strFromU8 } from "fflate";
import { parse } from "yaml";
import type { HonoEnv } from "../env";
import { gh, ghFetch, GhError, graphql, passthrough } from "../gh";

const q = (o: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") s.set(k, String(v));
  return s.toString();
};
const pickRun = (r: any) => ({
  id: r.id, name: r.name, display_title: r.display_title, run_number: r.run_number, run_attempt: r.run_attempt, event: r.event,
  status: r.status, conclusion: r.conclusion, head_branch: r.head_branch, head_sha: r.head_sha, path: r.path, workflow_id: r.workflow_id, check_suite_id: r.check_suite_id,
  created_at: r.created_at, run_started_at: r.run_started_at, updated_at: r.updated_at, html_url: r.html_url,
  actor: r.actor?.login, triggering_actor: r.triggering_actor?.login, head_commit: r.head_commit ? { message: r.head_commit.message, author: r.head_commit.author?.name } : null,
  referenced_workflows: (r.referenced_workflows ?? []).map((w: any) => ({ path: w.path, sha: w.sha, ref: w.ref })),
});

export const read = new Hono<HonoEnv>()
  .get("/me", async (c) => {
    const u = await gh<any>(c, "/user");
    return c.json({ login: u.login, id: u.id, name: u.name, avatar_url: u.avatar_url, appSlug: c.env.GITHUB_APP_SLUG ?? null });
  })
  .get("/installations", (c) =>
    passthrough(c, "/user/installations?per_page=100", (j) => ({
      total: j.total_count,
      installations: j.installations.map((i: any) => ({ id: i.id, account: { login: i.account.login, type: i.account.type, avatar_url: i.account.avatar_url }, repository_selection: i.repository_selection, html_url: i.html_url })),
    })))
  .get("/installations/:id{[0-9]+}/repos", (c) =>
    passthrough(c, `/user/installations/${c.req.param("id")}/repositories?${q({ per_page: c.req.query("per_page") ?? 30, page: c.req.query("page") })}`, (j) => ({
      total: j.total_count,
      repos: j.repositories.map((r: any) => ({ id: r.id, name: r.name, full_name: r.full_name, owner: r.owner.login, private: r.private, permissions: r.permissions, default_branch: r.default_branch, pushed_at: r.pushed_at, archived: r.archived })),
    })));

export const repo = new Hono<HonoEnv>()
  .get("/", (c) => passthrough(c, `/repos/${c.req.param("o")}/${c.req.param("r")}`, (r) => ({ full_name: r.full_name, default_branch: r.default_branch, permissions: r.permissions, private: r.private, html_url: r.html_url })))
  .get("/branches", (c) => passthrough(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/branches?per_page=100`, (j) => j.map((b: any) => ({ name: b.name, sha: b.commit.sha, protected: b.protected }))))
  .get("/commit/:ref{.+}", (c) =>
    passthrough(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/commits/${encodeURIComponent(c.req.param("ref"))}`, (j) => ({
      sha: j.sha, message: j.commit.message, author: j.author?.login ?? j.commit.author?.name, date: j.commit.author?.date ?? j.commit.committer?.date, html_url: j.html_url,
    })))
  .get("/checks/:sha{[0-9a-fA-F]{7,64}}", async (c) => {
    const base = `/repos/${c.req.param("o")}/${c.req.param("r")}/commits/${c.req.param("sha")}`;
    const [cr, st] = await Promise.all([gh<any>(c, `${base}/check-runs?per_page=100&filter=latest`), gh<any>(c, `${base}/status?per_page=100`)]);
    return c.json({
      check_runs: cr.check_runs.map((x: any) => ({ id: x.id, name: x.name, status: x.status, conclusion: x.conclusion, started_at: x.started_at, completed_at: x.completed_at, html_url: x.html_url, details_url: x.details_url, app: x.app?.slug, suite_id: x.check_suite?.id })),
      statuses: st.statuses.map((x: any) => ({ id: x.id, context: x.context, state: x.state, description: x.description, target_url: x.target_url, created_at: x.created_at, updated_at: x.updated_at })),
    });
  })
  .get("/runs", (c) =>
    passthrough(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/actions/${c.req.query("workflow") ? `workflows/${encodeURIComponent(c.req.query("workflow")!)}/` : ""}runs?${q({ head_sha: c.req.query("head_sha"), branch: c.req.query("branch"), event: c.req.query("event"), per_page: c.req.query("per_page") ?? 30 })}`, (j) => ({
      total: j.total_count, runs: j.workflow_runs.map(pickRun),
    })))
  .get("/environments", (c) => passthrough(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/environments?per_page=100`, (j) => (j.environments ?? []).map((e: any) => e.name)))
  .get("/last-run", (c) => passthrough(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/actions/runs?per_page=1`, (j) => (j.workflow_runs[0] ? pickRun(j.workflow_runs[0]) : null)))
  .get("/runs/:id{[0-9]+}", async (c) => {
    const base = `/repos/${c.req.param("o")}/${c.req.param("r")}/actions/runs/${c.req.param("id")}`;
    const [run, jobs, arts] = await Promise.all([gh<any>(c, base), gh<any>(c, `${base}/jobs?per_page=100&filter=latest`), gh<any>(c, `${base}/artifacts?per_page=100`)]);
    return c.json({
      run: pickRun(run),
      jobs: jobs.jobs.map((j: any) => ({ id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, started_at: j.started_at, completed_at: j.completed_at, html_url: j.html_url, workflow_sha: j.workflow_sha ?? null, runner_name: j.runner_name, labels: j.labels, steps: (j.steps ?? []).map((s: any) => ({ number: s.number, name: s.name, status: s.status, conclusion: s.conclusion, started_at: s.started_at, completed_at: s.completed_at })) })),
      artifacts: arts.artifacts.map((a: any) => ({ id: a.id, name: a.name, size_in_bytes: a.size_in_bytes, expired: a.expired, expires_at: a.expires_at, created_at: a.created_at })),
    });
  })
  .get("/runs/:id{[0-9]+}/result", async (c) => {
    const { o, r, id } = c.req.param() as { o: string; r: string; id: string };
    const arts = await gh<any>(c, `/repos/${o}/${r}/actions/runs/${id}/artifacts?name=result`);
    const a = arts.artifacts.find((x: any) => x.name === "result" && !x.expired);
    if (!a) return c.json({ result: null });
    const z = await ghFetch(c, `/repos/${o}/${r}/actions/artifacts/${a.id}/zip`, { redirect: "manual" });
    const loc = z.headers.get("location");
    if (!loc) throw new GhError(z.status, await z.json().catch(() => null));
    const blob = await fetch(loc); // short-lived signed URL, no auth header
    if (!blob.ok) throw new GhError(502, { message: `artifact download ${blob.status}` });
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (buf.length > 1_000_000) return c.json({ result: null, error: "result artifact too large" });
    const file = unzipSync(buf)["result.json"];
    if (!file || file.length > 65_536) return c.json({ result: null, error: "result.json missing or > 64 KB" });
    try {
      return c.json({ result: JSON.parse(strFromU8(file)) });
    } catch {
      return c.json({ result: null, error: "result.json is not JSON" });
    }
  })
  .get("/file", async (c) => {
    const path = c.req.query("path") ?? "";
    if (!/^[\w./-]+$/.test(path) || path.includes("..")) return c.json({ error: "bad path" }, 400);
    const j = await gh<any>(c, `/repos/${c.req.param("o")}/${c.req.param("r")}/contents/${path}?${q({ ref: c.req.query("ref") })}`);
    if (Array.isArray(j) || j.type !== "file") return c.json({ error: "not a file" }, 400);
    const bytes = Uint8Array.from(atob(j.content.replace(/\n/g, "")), (ch) => ch.charCodeAt(0));
    return c.json({ path: j.path, sha: j.sha, text: new TextDecoder().decode(bytes) });
  })
  /** Workflows from REST, enriched with `dispatchable` from the file text on the default branch. */
  .get("/workflows", async (c) => {
    const { o, r } = c.req.param() as { o: string; r: string };
    const [wf, tree] = await Promise.all([
      gh<any>(c, `/repos/${o}/${r}/actions/workflows?per_page=100`),
      graphql<any>(c, `query($o:String!,$r:String!){repository(owner:$o,name:$r){defaultBranchRef{name} object(expression:"HEAD:.github/workflows"){... on Tree{entries{path object{... on Blob{text}}}}}}}`, { o, r }),
    ]);
    const texts = new Map<string, string>((tree.repository?.object?.entries ?? []).map((e: any) => [e.path, e.object?.text ?? ""]));
    const dispatchable = (path: string) => {
      try {
        const on = parse(texts.get(path) ?? "")?.on;
        return on === "workflow_dispatch" || (Array.isArray(on) && on.includes("workflow_dispatch")) || (!!on && typeof on === "object" && "workflow_dispatch" in on);
      } catch {
        return false;
      }
    };
    return c.json({
      default_branch: tree.repository?.defaultBranchRef?.name,
      workflows: wf.workflows.map((w: any) => ({ id: w.id, name: w.name, path: w.path, state: w.state, html_url: w.html_url, dispatchable: texts.has(w.path) && dispatchable(w.path) })),
    });
  });
