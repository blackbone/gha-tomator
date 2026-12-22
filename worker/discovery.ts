import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { HonoEnv } from "./env";
import { esc } from "./oauth";
import { agentHead } from "./agent";
import { skillPath } from "./skills";
import { cookieName } from "./session";
import { DispatchBody, PublishBody } from "../shared/schemas";

/**
 * Public API discovery (tech plan §4): an RFC 9727 catalog for `/api` and `/mcp`, the OpenAPI document, an HTML
 * guide and a health check. No session, no GitHub calls, no user data.
 */
const origin = (c: Context) => new URL(c.req.url).origin;
const PUBLIC = { "Cache-Control": "public, max-age=3600" };

type Op = { summary: string; description?: string; parameters?: object[]; requestBody?: object; responses: Record<string, object>; security?: object[] };
const param = (name: string, where: "path" | "query" | "header", description: string, schema: object = { type: "string" }, required = where === "path") => ({ name, in: where, required, description, schema });
const ID = { type: "integer", minimum: 1 };
const REPO = [param("owner", "path", "Repository owner"), param("repo", "path", "Repository name")];
const ok = (description = "OK", content: object = { "application/json": {} }) => ({ description, content });
const err = (status: string) => ({ [status]: { $ref: `#/components/responses/E${status}` } });
const ERRORS = { ...err("401"), ...err("429") };
const op = (summary: string, parameters: object[] = [], { responses, ...extra }: Partial<Op> = {}): Op => ({ summary, parameters, ...extra, responses: { "200": ok(), ...ERRORS, ...responses } });
const body = (schema: z.ZodType) => {
  const { $schema, ...s } = z.toJSONSchema(schema, { io: "input" });
  return { required: true, content: { "application/json": { schema: s } } };
};

/** Origin-independent part of the OpenAPI document; built on first use so cold starts skip the schema conversion. */
function build() {
  const r = (path: string) => `/api/r/{owner}/{repo}${path}`;
  const paths: Record<string, Record<string, Op>> = {
    "/api/me": { get: op("Signed-in GitHub user") },
    "/api/installations": { get: op("GitHub App installations the user can see") },
    "/api/installations/{id}/repos": { get: op("Repositories of an installation, with the user's permissions", [param("id", "path", "Installation id", ID), param("page", "query", "Page", ID), param("per_page", "query", "Page size (default 30)", ID)]) },
    "/api/actions/search": { get: op("Search GitHub Marketplace actions", [param("q", "query", "At least 2 characters")], { responses: err("502") }) },
    "/api/actions/info": { get: op("Version, tags and inputs of an action", [param("uses", "query", "owner/repo[/path][@ref]", undefined, true)], { responses: err("400") }) },
    "/api/uses": { get: op("Source text of a reusable workflow or action (action.yml, then action.yaml) at a ref", [param("uses", "query", "owner/repo[/path]@ref", undefined, true)], { responses: { ...err("400"), "403": { description: "No access" }, "404": { description: "Not found" } } }) },
    [r("")]: { get: op("Repository, default branch and the user's permissions", REPO) },
    [r("/branches")]: { get: op("Branches", REPO) },
    [r("/runs")]: {
      get: op("Workflow runs, newest first", [
        ...REPO,
        param("workflow", "query", "Workflow file name or id"),
        param("branch", "query", "Branch"),
        param("event", "query", "Event"),
        param("status", "query", "Status or conclusion"),
        param("head_sha", "query", "Commit SHA"),
        param("per_page", "query", "Page size (default 30)", ID),
      ]),
    },
    [r("/environments")]: { get: op("Deployment environment names", REPO) },
    [r("/last-run")]: { get: op("Latest run or null", REPO) },
    [r("/runs/{id}")]: {
      get: op("Run with jobs, steps and artifacts", [...REPO, param("id", "path", "Run id", ID), param("If-None-Match", "header", "ETag of an earlier response")], { responses: { "304": { description: "Not modified" } } }),
    },
    [r("/runs/{id}/result")]: { get: op("The run's result.json artifact (≤ 64 KB) or null", [...REPO, param("id", "path", "Run id", ID), param("since", "query", "Attempt start time; ignore older artifacts")]) },
    [r("/jobs/{id}/log")]: { get: op("Tail of a job's plain-text log", [...REPO, param("id", "path", "Job id", ID), param("tail", "query", "Bytes, 1024 to 262144 (default 65536)", ID)]) },
    [r("/file")]: { get: op("A file's text and blob SHA", [...REPO, param("path", "query", "File path", undefined, true), param("ref", "query", "Branch, tag or SHA")], { responses: err("400") }) },
    [r("/workflows")]: { get: op("Workflows, with `dispatchable` from the default branch", REPO) },
    [r("/ci-tree")]: { get: op("Workflow files of the ci, default and release branches with their HEADs", REPO) },
    [r("/dispatch")]: { post: op("Start a workflow_dispatch run", REPO, { requestBody: body(DispatchBody), responses: err("400") }) },
    [r("/ci-branch")]: { post: op("Create the orphan ci branch (idempotent)", REPO) },
    [r("/publish")]: {
      post: op("Commit workflow files atomically, or open a pull request to ci", REPO, {
        requestBody: body(PublishBody),
        responses: { ...err("400"), "409": { description: "The branch moved since baseHead" }, "422": { description: "A workflow file is invalid" } },
      }),
    },
    "/mcp": {
      post: op("MCP Streamable HTTP endpoint (JSON-RPC 2.0, JSON responses, stateless)", [], {
        description: "Methods: initialize, ping, tools/list, tools/call. A 401 carries `WWW-Authenticate: Bearer resource_metadata=…`.",
        security: [{ oauth: ["mcp"] }],
        requestBody: { required: true, content: { "application/json": { schema: { type: ["object", "array"] } } } },
        responses: { "202": { description: "Notifications only" }, "400": { description: "Parse error" } },
      }),
    },
  };
  const e = (description: string) => ok(description, { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, message: { type: "string" } }, required: ["error"] } } });
  return {
    openapi: "3.1.0",
    info: { title: "gha-tomator", version: "1.0.0", description: "GitHub Actions panel API (`/api`) and MCP server (`/mcp`). Every operation acts with the caller's GitHub App user token; GitHub decides access." },
    security: [{ session: [] }, { oauth: ["mcp"] }],
    paths,
    responses: {
      E400: e("Invalid input"),
      E401: e("Missing or expired credentials"),
      E429: { ...e("Rate limited"), headers: { "Retry-After": { schema: { type: "integer" } } } },
      E502: e("Upstream failure"),
    },
  };
}
let spec: ReturnType<typeof build> | undefined;

/** The OpenAPI document for this origin. */
function openapi(c: Context) {
  spec ??= build();
  const o = origin(c);
  const { responses, ...rest } = spec;
  return {
    ...rest,
    servers: [{ url: o }],
    components: {
      responses,
      securitySchemes: {
        session: {
          type: "apiKey",
          in: "cookie",
          name: cookieName(c, "s"),
          description: `Browser session set by ${o}/auth/login (GitHub sign-in). POST requests also need \`Origin: ${o}\`, \`X-Requested-With: gha-tomator\` and a JSON body.`,
        },
        oauth: {
          type: "oauth2",
          description: `MCP authorization (OAuth 2.1, PKCE S256, dynamic client registration at ${o}/oauth/register). Send the access token as \`Authorization: Bearer <token>\`; /api accepts it too.`,
          flows: { authorizationCode: { authorizationUrl: `${o}/oauth/authorize`, tokenUrl: `${o}/oauth/token`, refreshUrl: `${o}/oauth/token`, scopes: { mcp: "Use the MCP server and /api as the signed-in GitHub user, within the GitHub App's permissions" } } },
        },
      },
    },
  };
}

/** The HTML API guide for `origin`; site search indexes it too. */
export function guideHtml(origin: string) {
  spec ??= build();
  const o = esc(origin);
  const rows = Object.entries(spec.paths)
    .flatMap(([path, ops]) => Object.entries(ops).map(([m, x]) => `<tr><td><code>${m.toUpperCase()} ${esc(path)}</code></td><td>${esc(x.summary)}</td></tr>`))
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>gha-tomator API</title>${agentHead(origin)}
<style>body{margin:0 auto;max-width:860px;padding:24px;background:#0d1117;color:#e6edf3;font:15px/1.5 system-ui,sans-serif}a,code{color:#79c0ff}table{border-collapse:collapse;width:100%}td{border-top:1px solid #30363d;padding:6px 8px;vertical-align:top}</style></head><body><main>
<h1>gha-tomator API</h1>
<p>Machine-readable: <a href="${o}/api/openapi.json">OpenAPI document</a>, <a href="${o}/.well-known/api-catalog">API catalog</a>, <a href="${o}/api/health">health</a>.</p>
<h2 id="api">Panel API: <code>${o}/api</code></h2>
<p>JSON over HTTPS. Authenticate with one of:</p>
<ul>
<li><strong>Cookie</strong>: sign in at <a href="${o}/auth/login">${o}/auth/login</a>; the browser keeps the session cookie. POST requests also need <code>Origin: ${o}</code>, <code>X-Requested-With: gha-tomator</code> and <code>Content-Type: application/json</code>.</li>
<li><strong>Bearer</strong>: <code>Authorization: Bearer &lt;token&gt;</code> with an MCP access token (below). No CSRF headers needed.</li>
</ul>
<p>Without credentials every operation returns 401. Rate limits return 429 with <code>Retry-After</code>. GitHub errors (403, 404, 422) come back with their status and <code>{"error","message"}</code>.</p>
<table>${rows}</table>
<h2 id="mcp">MCP server: <code>${o}/mcp</code></h2>
<p>Streamable HTTP, <code>POST</code> JSON-RPC 2.0, JSON responses, stateless. Send <code>Authorization: Bearer &lt;token&gt;</code>; call <code>tools/list</code> for the tools.</p>
<ol>
<li>Without a token, <code>POST /mcp</code> returns 401 with <code>WWW-Authenticate: Bearer resource_metadata="${o}/.well-known/oauth-protected-resource/mcp"</code>; read that document for the issuer and the <code>mcp</code> scope.</li>
<li>Read <a href="${o}/.well-known/oauth-authorization-server">${o}/.well-known/oauth-authorization-server</a>.</li>
<li>Register a client at <code>POST ${o}/oauth/register</code> with <code>redirect_uris</code>.</li>
<li>Send the user to <code>${o}/oauth/authorize</code> (code flow, PKCE S256). They approve and sign in with GitHub.</li>
<li>Exchange the code at <code>POST ${o}/oauth/token</code>; refresh there with <code>grant_type=refresh_token</code>. Access tokens last up to 8 hours.</li>
</ol>
<p>Server card: <a href="${o}/.well-known/mcp/server-card.json">${o}/.well-known/mcp/server-card.json</a>.</p>
</main></body></html>`;
}

/** RFC 9727 catalog: one RFC 9264 linkset entry per API, absolute for this origin. */
export function apiCatalog(c: Context) {
  const o = origin(c);
  const links = {
    "service-desc": [{ href: `${o}/api/openapi.json`, type: "application/json" }],
    "service-doc": [{ href: `${o}/api/docs`, type: "text/html" }],
    status: [{ href: `${o}/api/health`, type: "application/json" }],
  };
  return c.body(JSON.stringify({ linkset: [{ anchor: `${o}/api`, ...links }, { anchor: `${o}/mcp`, ...links }] }), 200, {
    ...PUBLIC,
    "Content-Type": 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    Link: `<${o}/.well-known/api-catalog>; rel="api-catalog"`,
  });
}

/** ARD points to public descriptions, not the authenticated operations. */
export function aiCatalog(c: Context) {
  const { origin, hostname } = new URL(c.req.url);
  return c.json({
    specVersion: "1.0",
    host: { identifier: origin, displayName: "gha-tomator" },
    entries: [
      {
        identifier: `urn:air:${hostname}:server:gha-tomator`,
        displayName: "GitHub Actions MCP server",
        type: "application/mcp-server-card+json",
        url: `${origin}/.well-known/mcp/server-card.json`,
        representativeQueries: ["List recent workflow runs on my branch", "Start a manual GitHub Actions workflow"],
      },
      {
        identifier: `urn:air:${hostname}:api:gha-tomator`,
        displayName: "GitHub Actions panel API",
        type: "application/vnd.oai.openapi+json",
        url: `${origin}/api/openapi.json`,
        representativeQueries: ["Which API lists repository workflows?", "What fields does the workflow dispatch request accept?"],
      },
      {
        identifier: `urn:air:${hostname}:skill:diagnose-workflow-run`,
        displayName: "Diagnose a failed GitHub Actions run",
        type: "application/agent-skills+md",
        url: `${origin}${skillPath}`,
        representativeQueries: ["Which step failed in my CI run?", "Explain the error in my GitHub Actions job log"],
      },
    ],
  }, 200, PUBLIC);
}

const open = cors();
/** Mount at `/api` ahead of the session middleware. */
export const discovery = new Hono<HonoEnv>()
  .get("/openapi.json", open, (c) => c.json(openapi(c), 200, PUBLIC))
  .get("/docs", (c) => c.html(guideHtml(origin(c)), 200, PUBLIC))
  .get("/health", open, (c) => c.json({ status: "ok" }, 200, { "Cache-Control": "no-store" }));
