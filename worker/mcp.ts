import type { Context } from "hono";
import type { HonoEnv, Session } from "./env";
import { ACCESS_AAD } from "./guard";
import { unseal } from "./session";
import { resourceMetadataUrl } from "./oauth";

/**
 * Remote MCP server (Streamable HTTP, JSON responses, stateless). Every tool is a call into `/api` in-process with
 * the caller's bearer token, so validation, rate limits and GitHub error mapping are the UI's.
 */
export type ApiCall = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER = { serverInfo: { name: "gha-tomator", version: "1.0.0" }, capabilities: { tools: {} } };

export function serverCard(c: Context<HonoEnv>) {
  return c.json({
    version: "1.0",
    protocolVersion: VERSIONS[0],
    ...SERVER,
    transport: { type: "streamable-http", endpoint: new URL("/mcp", c.req.url).href },
    authentication: { required: true, schemes: ["bearer", "oauth2"] },
  });
}

const str = { type: "string" } as const;
const int = { type: "integer" } as const;
const repo = { owner: { ...str, description: "Repository owner" }, repo: { ...str, description: "Repository name" } };
const obj = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const RO = { readOnlyHint: true, openWorldHint: true };

type Args = Record<string, any>;
type Tool = { name: string; description: string; inputSchema: object; annotations?: object; run: (a: Args, api: ApiCall) => Promise<unknown> };

class ToolError extends Error {
  constructor(public status: number, public body: unknown) {
    super(`HTTP ${status}`);
  }
}
async function get(api: ApiCall, path: string, init?: Parameters<ApiCall>[1]) {
  const r = await api(path, init);
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new ToolError(r.status, body);
  return body as any;
}
const qs = (o: Args) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const t = s.toString();
  return t ? `?${t}` : "";
};
const seg = (s: unknown) => encodeURIComponent(String(s ?? ""));
const r = (a: Args) => `/r/${seg(a.owner)}/${seg(a.repo)}`;

const TOOLS: Tool[] = [
  {
    name: "list_repos",
    description: "Repositories where the gha-tomator GitHub App is installed and the user has access.",
    inputSchema: obj({}),
    annotations: RO,
    async run(_, api) {
      const { installations } = await get(api, "/installations");
      const out: unknown[] = [];
      for (const i of installations) {
        for (let page = 1; page <= 10; page++) {
          const j = await get(api, `/installations/${i.id}/repos?per_page=100&page=${page}`);
          out.push(...j.repos.map((x: any) => ({ full_name: x.full_name, private: x.private, default_branch: x.default_branch, archived: x.archived, can_write: !!x.permissions?.push })));
          if (j.repos.length < 100) break;
        }
      }
      return out;
    },
  },
  { name: "list_workflows", description: "Workflows of a repository, with `dispatchable` (has workflow_dispatch on the default branch).", inputSchema: obj(repo, ["owner", "repo"]), annotations: RO, run: (a, api) => get(api, `${r(a)}/workflows`) },
  {
    name: "list_runs",
    description: "Recent workflow runs, newest first.",
    inputSchema: obj(
      { ...repo, workflow: { ...str, description: "Workflow file name (ci.yml) or id" }, branch: str, event: str, status: { ...str, description: "queued, in_progress, completed, success, failure, …" }, head_sha: str, per_page: { ...int, maximum: 100 } },
      ["owner", "repo"],
    ),
    annotations: RO,
    run: (a, api) => get(api, `${r(a)}/runs${qs({ workflow: a.workflow, branch: a.branch, event: a.event, status: a.status, head_sha: a.head_sha, per_page: a.per_page })}`),
  },
  {
    name: "get_run",
    description: "One run: status, jobs with steps, artifacts of the current attempt and the build result (result.json artifact) when there is one.",
    inputSchema: obj({ ...repo, run_id: int }, ["owner", "repo", "run_id"]),
    annotations: RO,
    async run(a, api) {
      const d = await get(api, `${r(a)}/runs/${Number(a.run_id)}`);
      const since = d.run?.run_started_at;
      const hasResult = d.artifacts?.some((x: any) => x.name === "result" && !x.expired && (!since || x.created_at >= since));
      const result = hasResult ? (await get(api, `${r(a)}/runs/${Number(a.run_id)}/result${qs({ since })}`)).result : null;
      return { ...d, result };
    },
  },
  {
    name: "get_job_log",
    description: "Tail of a job's plain-text log.",
    inputSchema: obj({ ...repo, job_id: int, tail_kb: { ...int, minimum: 1, maximum: 256, description: "default 64" } }, ["owner", "repo", "job_id"]),
    annotations: RO,
    run: (a, api) => get(api, `${r(a)}/jobs/${Number(a.job_id)}/log${qs({ tail: a.tail_kb ? a.tail_kb * 1024 : undefined })}`),
  },
  { name: "get_file", description: "A file's text and blob SHA.", inputSchema: obj({ ...repo, path: str, ref: { ...str, description: "Branch, tag or SHA; default branch if omitted" } }, ["owner", "repo", "path"]), annotations: RO, run: (a, api) => get(api, `${r(a)}/file${qs({ path: a.path, ref: a.ref })}`) },
  {
    name: "get_ci_tree",
    description: "All workflow files of the `ci`, default and `release` branches with their HEADs (`baseHead`, `heads`), as the CI editor loads them. Use the HEAD of the target branch as `baseHead` for publish.",
    inputSchema: obj(repo, ["owner", "repo"]),
    annotations: RO,
    run: (a, api) => get(api, `${r(a)}/ci-tree`),
  },
  {
    name: "dispatch",
    description: "Start a workflow_dispatch workflow. Returns workflow_run_id.",
    inputSchema: obj({ ...repo, workflow: { ...str, description: "Workflow file name (deploy.yml) or numeric id" }, ref: { ...str, description: "Branch or tag" }, inputs: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } } }, ["owner", "repo", "workflow", "ref"]),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: (a, api) => get(api, `${r(a)}/dispatch`, { method: "POST", body: { workflow: /^\d+$/.test(String(a.workflow)) ? Number(a.workflow) : a.workflow, ref: a.ref, inputs: a.inputs ?? {} } }),
  },
  {
    name: "publish",
    description: "Commit workflow files to `ci`, the default branch or `release` atomically (fails with `stale` if the branch moved since baseHead), or open a PR to `ci`. content null deletes a file. Files are validated as on the UI.",
    inputSchema: obj(
      {
        ...repo,
        branch: { ...str, description: "ci (default), the default branch or release" },
        files: { type: "array", minItems: 1, maxItems: 50, items: obj({ path: str, content: { type: ["string", "null"] } }, ["path", "content"]) },
        baseHead: { ...str, description: "HEAD SHA of the target branch the edit is based on (get_ci_tree)" },
        mode: { type: "string", enum: ["commit", "pr"] },
        message: str,
      },
      ["owner", "repo", "files", "baseHead", "mode", "message"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: (a, api) => get(api, `${r(a)}/publish`, { method: "POST", body: { branch: a.branch, files: a.files, baseHead: a.baseHead, mode: a.mode, message: a.message } }),
  },
];
const byName = new Map(TOOLS.map((t) => [t.name, t]));

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
const ok = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (v: unknown, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(v) }], ...(isError && { isError }) });

class Unauthorized extends Error {}

async function handle(m: Rpc, api: ApiCall) {
  if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return err(m?.id, -32600, "invalid request");
  if (m.id === undefined) return null; // notification
  switch (m.method) {
    case "initialize": {
      const v = m.params?.protocolVersion;
      return ok(m.id, { protocolVersion: VERSIONS.includes(v) ? v : VERSIONS[0], ...SERVER, instructions: "GitHub Actions for repositories where the gha-tomator App is installed. Acts with the signed-in user's GitHub permissions." });
    }
    case "ping":
      return ok(m.id, {});
    case "tools/list":
      return ok(m.id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const t = byName.get(m.params?.name);
      if (!t) return err(m.id, -32602, `unknown tool ${m.params?.name}`);
      try {
        return ok(m.id, text(await t.run(m.params?.arguments ?? {}, api)));
      } catch (e) {
        if (!(e instanceof ToolError)) throw e;
        if (e.status === 401) throw new Unauthorized();
        return ok(m.id, text(e.body ?? { error: e.message }, true));
      }
    }
    default:
      return err(m.id, -32601, `method not found: ${m.method}`);
  }
}

const unauthorized = (c: Context<HonoEnv>) =>
  c.json({ error: "unauthenticated" }, 401, { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(c)}"` });

export async function mcp(c: Context<HonoEnv>, api: ApiCall) {
  const tok = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  const s = tok ? await unseal<Session>(c.env, tok, ACCESS_AAD) : null;
  if (!s || s.exp * 1000 < Date.now() + 30_000) return unauthorized(c);
  const body = await c.req.json<Rpc | Rpc[]>().catch(() => undefined);
  if (body === undefined) return c.json(err(null, -32700, "parse error"), 400);
  try {
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(m, api)))).filter(Boolean);
      return out.length ? c.json(out) : c.body(null, 202);
    }
    const out = await handle(body, api);
    return out ? c.json(out) : c.body(null, 202);
  } catch (e) {
    if (e instanceof Unauthorized) return unauthorized(c);
    throw e;
  }
}
