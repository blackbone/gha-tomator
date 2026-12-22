# Technical plan: public GitHub Actions panel

Complements [spec.md](spec.md). Full scope, no MVP split. Plan only: no code, no CI runs.

## 1. Architecture

```
Browser ── same origin ──► Cloudflare Worker (single deploy)
  React SPA (static assets)       ├─ /assets, /*  → SPA (index.html fallback)
  TanStack Query (in-memory cache)├─ /auth/*      → sign-in, callback, sign-out
                                  ├─ /api/*       → API metadata, health and authenticated GitHub routes
Agent (MCP client) ───────────────►├─ /mcp         → MCP JSON-RPC → /api/* in-process (Bearer)
                                  └─ /oauth/*, /.well-known/* → MCP OAuth, API catalog and public search
```

- One domain, one Worker: Static Assets + Hono API. No SSR, no microservices.
- No state of our own: no DB, no KV, no queues. The session lives entirely in an encrypted cookie (browser) or an encrypted bearer token (agents).
- Public site ≠ public access: every GitHub request uses the cookie owner's user token.
- All GitHub calls go through the Worker, because the token never reaches JS. The Worker is a set of explicit routes, not a proxy.

### Frontend vs Worker

| Frontend (no server) | Worker (stateless) |
|---|---|
| Routing, UI, theme | OAuth callback: exchange `code` + `code_verifier` for a token (needs the client secret) |
| YAML parsing, graph, in-place patch, diff | Session encryption and verification |
| Workflow validation, cycle detection | GitHub calls with the user token, allowlisted routes only |
| Polling schedule, in-memory ETags | Ref/path checks on write, re-validation |
| Building the dispatch form | CSRF, rate limit, `Cache-Control: private, no-store` |

## 2. Stack

| Layer | Choice | Note |
|---|---|---|
| Language | TypeScript strict | `noUncheckedIndexedAccess` |
| Build | Vite, pnpm | single package |
| UI | React, React Router, TanStack Query | |
| Styles | Tailwind, shadcn/ui, Lucide | dark by default, light via toggle, no animations |
| Graph | React Flow (`@xyflow/react`), auto-layout with elkjs or dagre | canvas can come from [workflow-editor](https://github.com/timoa/workflow-editor) (MIT); don't take its YAML export |
| YAML | `yaml` (eemeli) | parsing with node ranges, patching the source text |
| Validation | `@actions/workflow-parser` | workflow schema; acyclic `needs` and references are our own code |
| Diff | `diff` (jsdiff) + own renderer | unified, line-based |
| YAML tab | CodeMirror 6 | lighter than Monaco |
| API | Hono on Workers, Zod, fflate (unzip `result` artifact) | |
| GitHub client | `@octokit/core` + `@octokit/plugin-rest-endpoint-methods` + `@octokit/graphql` | `fetch`-based. Verify Workers compatibility in the spike (P0). Fallback: a thin `fetch` wrapper. |
| Tests | Vitest (logic, YAML patches, Worker routes via `@cloudflare/vitest-plugin`, formerly `vitest-pool-workers`), Playwright (flows) | |

## 3. Project layout

```
/
  src/                       # SPA
    main.tsx  router.tsx
    api/                     # fetch client, query keys, ETag cache
    features/
      auth/                  # sign-in, "App not installed" screen
      repos/                 # repo picker
      actions/               # workflow list, run list, dispatch form
      runs/                  # run card
      editor/                # canvas, properties panel, YAML, diff, publish
    lib/
      yaml/                  # parse.ts patch.ts graph.ts validate.ts cycles.ts
      poll.ts                # intervals, backoff
      favicon.ts             # run status → tab icon
    assets/favicon/          # tab icons (Tomator, run states), apart from screen illustrations
    components/ui/           # shadcn
  worker/
    index.ts                 # Hono app, assets fallback
    auth.ts                  # /auth/login, /auth/callback, /auth/logout
    session.ts               # AES-GCM seal/unseal cookie
    gh.ts                    # per-request Octokit factory, error mapping, Retry-After
    guard.ts                 # CSRF, rate limit, ref/path checks
    routes/
      repos.ts runs.ts dispatch.ts files.ts publish.ts
  shared/
    schemas.ts               # Zod: API inputs and response shapes
  e2e/                       # Playwright
  wrangler.jsonc
```

## 4. API (same-origin, `/api`)

### Public API discovery

The Worker handles `GET /.well-known/api-catalog` before the asset fallback. Return 200 with `Content-Type: application/linkset+json` and a [JSON linkset](https://www.rfc-editor.org/rfc/rfc9264#section-4.2). The `linkset` array has one object per `anchor` (`/api` and `/mcp`). Use the request origin to make every `anchor` and `href` absolute. Each relation is an array of objects with `href` and `type`.

| Relation | Public GET | Media type | Content |
|---|---|---|---|
| `service-desc` | `/api/openapi.json` | `application/json` | OpenAPI document covering the HTTP API, `POST /mcp` and their authentication requirements |
| `service-doc` | `/api/docs` | `text/html` | How to authenticate and call each API |
| `status` | `/api/health` | `application/json` | Worker liveness, `{"status":"ok"}` |

Serve these read-only resources without a session or calls to GitHub. Keep the existing OAuth metadata routes and all session checks on the GitHub routes.

### Authenticated GitHub routes

All responses `Cache-Control: private, no-store`. Inputs validated with Zod. `:owner/:repo` checked for format. Access is checked by GitHub.

| Method and path | GitHub | Note |
|---|---|---|
| `GET /api/me` | `GET /user` | login, avatar |
| `GET /api/installations` | `GET /user/installations` | paginated |
| `GET /api/installations/:id/repos?page=` | `GET /user/installations/{id}/repositories` | includes `permissions` |
| `GET /api/r/:o/:r/branches?q=` | `GET /repos/{o}/{r}/branches` | |
| `GET /api/r/:o/:r/commit/:ref` | `GET /repos/{o}/{r}/commits/{ref}` | ref → SHA |
| `GET /api/r/:o/:r/runs?head_sha=&workflow=&branch=` | `GET /repos/{o}/{r}/actions/runs` | ETag |
| `GET /api/r/:o/:r/runs/:id` | `.../actions/runs/{id}` + `/jobs` + `/artifacts` | one response, ETag per part |
| `GET /api/r/:o/:r/runs/:id/result?since=` | `.../runs/{id}/artifacts?name=result` → `.../artifacts/{aid}/zip` (redirect) | Worker unzips (fflate), returns `result.json` (≤ 64 KB). Cache-able per run once completed, still `private`. |
| `GET /api/r/:o/:r/last-run` | `.../actions/runs?per_page=1` | for the repo list, called only for visible rows |
| `GET /api/r/:o/:r/workflows` | `.../actions/workflows` | |
| `GET /api/r/:o/:r/file?ref=&path=` | `GET /repos/{o}/{r}/contents/{path}?ref=` | raw text + blob SHA |
| `GET /api/r/:o/:r/ci-tree` | GraphQL: `ci`, default branch and `release` HEADs + all `.github/workflows/*` from each, `.github/ci-graph.json` from `ci` | one request for the whole graph; `heads: {branch: oid}` for entry branches |
| `POST /api/r/:o/:r/dispatch` | `POST .../workflows/{id}/dispatches` | `X-GitHub-Api-Version: 2026-03-10`, returns `workflow_run_id` |
| `POST /api/r/:o/:r/ci-branch` | REST `git/trees` (empty `.github/workflows/.gitkeep`) → `git/commits` (`parents: []`) → `git/refs` `refs/heads/ci` | orphan `ci`; an existing ref is success |
| `POST /api/r/:o/:r/publish` | GraphQL `createCommitOnBranch` (+ REST `git/refs`, `pulls` for PR) | see §8 |
| `GET /api/r/:o/:r/jobs/:id/log?tail=` | `.../actions/jobs/{id}/logs` (redirect) | last `tail` bytes (≤ 256 KB) of the plain-text log |
| `GET /api/uses?uses=owner/repo[/path]@ref` | `GET /repos/{o}/{r}/contents/{path}?ref=` (raw) | external `uses` source for the read-only graph: a `.github/workflows/*.y(a)ml` path is that file, else `{path}/action.yml`, then `action.yaml`; `{kind, path, ref, text}`; no `@ref` → 400; GitHub 404/403 passed through |

ETag: the client keeps ETags per request path, with the body they belong to, in memory and sends `If-None-Match`. The Worker forwards the header to GitHub and passes the 304 back. A 304 doesn't count against the primary rate limit.

Run cache (keys in `src/api/types.ts`, `runKeys`):
- `GET /runs/:id` carries a composite ETag: one upstream ETag per part (run, jobs, artifacts). All parts 304 → 304. Otherwise the Worker refetches the parts that answered 304 and returns a full `RunDetail`, unless the request has `X-Gk-Patch: 1` next to `If-None-Match`: then it returns a `RunDetailPatch` without the unchanged parts, and the client merges it over the body it holds for that ETag. The client sends the header only when it holds that body.
- Results and artifacts belong to one attempt. GitHub lists the artifacts of every attempt of a run; one belongs to the current attempt when it was created at or after `run.run_started_at` (GitHub resets it on a re-run). The card lists only those artifacts. The result query is keyed by `owner/repo/id/run_attempt` and runs only when such a live `result` artifact is listed (or the list is full at 100). It sends `?since=<run_started_at>`, and the Worker returns `result.json` from the newest non-expired `result` artifact created at or after `since` (without `since`: of the whole run). A re-run (same `id`, higher `run_attempt`) never shows the previous attempt's result or artifacts, also when it uploads none.
- The cache is per tab and in memory only: nothing is persisted or shared, and it is dropped when the session ends (401 or sign-out).

## 5. Sign-in and session

### 5.1 Flow

1. `GET /auth/login` → the Worker generates `state` and `code_verifier`, puts them in cookie `__Host-oauth` (AES-GCM, `HttpOnly; Secure; SameSite=Lax; Max-Age=600`), redirects to `github.com/login/oauth/authorize?client_id&redirect_uri&state&code_challenge&code_challenge_method=S256`.
2. `GET /auth/callback?code&state` → check `state` against the cookie, exchange `code` + `code_verifier` + `client_secret` for a token. Delete `__Host-oauth`. A failure redirects to `/?error=state|denied|exchange|user` (plus `back`), never with GitHub's body; the SPA shows the reason and "Try again". A callback without `state` (App installation) starts a fresh `/auth/login`.
3. The Worker sets `__Host-s` = AES-GCM(`{tok, exp, uid, login}`) with key `SESSION_KEY`. Attributes: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=exp-now-60`. The refresh token is discarded.
4. Redirect to the SPA. The SPA calls `/api/me`.
5. `POST /auth/logout` → revoke the token (`DELETE /applications/{client_id}/token`, basic auth with client id/secret), clear the cookie.

### 5.2 Lifecycle

- Session ≤ 8 h (token lifetime). Expired, or GitHub returned 401 → the Worker clears the cookie and returns 401, the SPA shows "Sign in again".
- Rotating `SESSION_KEY` invalidates all sessions. Acceptable.
- Tokens and secrets are never logged. Worker logs contain no `Authorization`/`Cookie` headers.
- Expiring user tokens are enabled in the App. The Worker needs neither installation tokens nor the App private key.

### 5.3 Protection

- CSRF: mutations (`POST`) require `Origin` to match our own origin and the header `X-Requested-With: gha-tomator`. `SameSite=Lax` + mandatory JSON (`Content-Type: application/json`) force a preflight on cross-origin attempts.
- Rate limit: Workers Rate Limiting binding. By `uid` for authenticated `/api/*`, by IP for `/auth/*`. A separate hard limit for `dispatch` and `publish`.
- No arbitrary proxy: only the routes in §4; GitHub URLs are built on the server.
- No shared cache: `Cache-Control: private, no-store`, no Cache API.
- CSP: `default-src 'self'`, images from `avatars.githubusercontent.com`.

### 5.4 MCP (agents)

Endpoints (CORS `*` on metadata, register and token):
- `GET /.well-known/oauth-protected-resource` returns `resource: <origin>` without a trailing slash. `GET /.well-known/oauth-protected-resource/mcp` returns `resource: <origin>/mcp`. Both return HTTP 200 and `application/json` without authentication, with `authorization_servers: [<origin>]`, `scopes_supported: ["mcp"]` and `bearer_methods_supported: ["header"]`. Use the request origin for all URLs.
- `GET /.well-known/oauth-authorization-server` → RFC 8414 metadata: `code` only, `S256` only, `token_endpoint_auth_methods_supported: ["none"]` and `scopes_supported: ["mcp"]`. The grant defaults to `mcp` when omitted. Token responses report the granted scope on issue and refresh.
- `POST /oauth/register` (RFC 7591) → `client_id` = seal(`{n: client_name, ru: redirect_uris}`, aad `mcid`). Nothing stored. Redirect URIs: `https:` or `http://localhost|127.0.0.1` or a custom scheme (native apps); never `javascript:`/`data:`.
- `GET /oauth/authorize?client_id&redirect_uri&state&code_challenge&code_challenge_method=S256` → check `client_id` and that `redirect_uri` is registered in it → consent page (dark, client name + redirect host). `POST /oauth/authorize` (same Origin, sealed request in a hidden field) → `__Host-oauth` cookie with `mcp: {ru, st, cc, cid}` → GitHub authorize (own PKCE). Same callback as the browser: `/auth/callback`, so the App needs no new callback URL.
- `/auth/callback` with `mcp` in the cookie: exchange the GitHub code (keeps `refresh_token`), then redirect to the client's `redirect_uri?code&state`. `code` = seal(`{tok, exp, rt, rexp, uid, login, cc, cid, ru}`, aad `mcode`, 60 s TTL).
- `POST /oauth/token`, form body:
  - `authorization_code`: unseal `code`, check TTL, `client_id`, `redirect_uri`, `S256(code_verifier) = cc` → `{access_token, refresh_token, expires_in, token_type: "Bearer"}`.
  - `refresh_token`: unseal, check `client_id`, call GitHub `grant_type=refresh_token` → new pair. GitHub refused → `invalid_grant` (agent signs in again).
  - access token = seal(`Session`, aad `mat`), refresh token = seal(`{rt, rexp, uid, login, cid}`, aad `mrt`).
- `/api/*` accepts `Authorization: Bearer <access token>` as an alternative to the cookie. CSRF checks are skipped for bearer requests (a browser never attaches it on its own). 401 on `/mcp` carries `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"`. Discovery links describing `/mcp` point to that same document.
- `POST /mcp`: JSON-RPC (`initialize`, `ping`, `tools/list`, `tools/call`; notifications → 202). Each tool is a call into the `/api` Hono app in-process with the same bearer, so validation, rate limits and error mapping are shared with the UI. GitHub errors come back as tool results with `isError: true`.

### 5.5 Search for Agents

Handle `GET /.well-known/search` before the asset fallback. Search the public page text bundled with the Worker, without reading sessions or calling GitHub. Rank passages by matching terms in titles and text. Return `text/markdown; charset=utf-8` with an `Accept-Query` header on success, including empty results. Start the Markdown content after front matter with `# Search results for: "<query>"`. Render the query as escaped single-line text. Use absolute source links. Invalid queries get a Markdown error, never the SPA fallback.

Use the same four values in HTML `<head>` meta tags named `agent:instructions`, `agent:endpoint`, `agent:method`, `agent:documentation` and under `agent:` in Markdown front matter, including the Markdown homepage and results. Explain how to search by keyword or question and read the Markdown results. Use `https://<host>/.well-known/search?q={query}` with the literal placeholder, `GET` and [Cloudflare’s Search for Agents documentation](https://developers.cloudflare.com/ai-search/how-to/search-for-agents/). Preserve normal HTML navigation and vary negotiated page responses by `Accept`.

### 5.6 WebMCP in the browser

Register `get_panel_help` at app startup outside the sign-in gate. Scope `search_repositories` and `open_actions` to the repo picker and `list_workflows`, `list_runs` and `open_run` to Actions. Reuse the picker filter, current query results and router. Validate arguments and limit navigation to listed targets. Distinguish loading and errors from empty lists.

Use the first available registration method. Prefer `document.modelContext.registerTool`, then [`window.toolManager.registerTool`](https://webmachinelearning.github.io/webmcp/), then older Chrome's `navigator.modelContext.registerTool`. Each tool has a unique name, description, JSON Schema `inputSchema` and async `execute`. For ToolManager, nest the description and schemas, including `outputSchema`, under `naturalLanguageProperties`. Pass an AbortController's signal in the registration options and abort on cleanup. Handle registration failures independently. Missing support or a rejected promise must leave the panel usable.

Use [declarative WebMCP](https://github.com/webmachinelearning/webmcp/blob/main/declarative-api-explainer.md) on the four panel forms. Set unique `toolname` and `tooldescription` attributes and give every input and select a stable `name` and `toolparamdescription`. Group radios by name with distinct values. Keep workflow inputs separate from the branch parameter. Preserve React state, validation and submit handlers. Omit `toolautosubmit`.

## 6. GitHub App permission matrix

| Permission | Level | Used by routes |
|---|---|---|
| Metadata | read | installations, repos, branches |
| Contents | write | file (read), publish (write), refs for PR |
| Workflows | write | publish of any `.github/workflows/*` |
| Actions | write | runs, workflows (read), dispatch (write) |
| Pull requests | write | publish in PR mode |

| Action | Minimum user role | GitHub refusal when missing |
|---|---|---|
| Read | read | 404 (private) / 403 |
| Dispatch | write | 403/404 |
| Commit to `ci` | write + `ci` rules | 403/422 |
| PR to `ci` | write | 403/422 |

The UI uses `permissions.push` from the repo list for hints. GitHub decides on every action.

## 7. Status updates (polling)

TanStack Query, no WebSocket, no server state.

| Data | Interval | Condition |
|---|---|---|
| Open active run (+ jobs) | 5–10 s visible, about 30 s hidden, with jitter | stop after `completed`, a permanent error or leaving the card |
| Run list | 20–30 s | screen visible |
| Build result (`result.json`) | once, after the run is `completed` | |
| Repo list "last run" | once per visible row | no polling |
| Completed run | none | |

- Keep `refetchIntervalInBackground: false` by default, `refetchOnWindowFocus: true`, `refetchOnReconnect: true`. Only the open active run detail query opts into background refresh for the favicon (§6.2 of the spec). Reuse its status and conclusion, with the same offline and rate-limit pauses. No second poller.
- Only the open screen's data is fetched.
- ETag on every GET in §4.
- 429/403 secondary: the Worker returns `Retry-After` (from GitHub or from `x-ratelimit-reset`). The client pauses polling for that long. Without the header: exponential backoff from 60 s, capped at 15 min.
- The UI shows the time of the last successful refresh. Data older than 3 intervals, or after an error, is marked stale.
- No log streaming: links to GitHub (`html_url` of run/job).
- Budget: one active run ≈ 2 requests / 7 s ≈ 1000/h, mostly 304s. User token limit 5000/h.
- Webhooks + SSE only if measurements show polling can't keep up.

After dispatch the SPA immediately opens `/:owner/:repo/runs/:workflow_run_id`. While the run isn't visible in the API yet (404 for the first seconds), the card shows "creating" and retries the GET with backoff. The dispatch POST is never retried automatically.

## 8. Writing to CI

### 8.1 Client

1. Load: `ci-tree` → texts of all files + `baseHead` (`ci` HEAD SHA).
2. Graph and panel edits → in-place patch of the source text by node ranges (`yaml` with `keepSourceTokens`). Structured values (`on`, `with`, `env`, `steps`) are replaced by key: the new value is merged into the old YAML node (map entries by key, list items by equal content then index; unchanged nodes reused, comments copied), serialized by `yaml` at the key's indentation and spliced over the old value's range. Comments are edited as text: the `# …` lines right above an item's line. Adding `needs` inserts a line with the indentation of the job's sibling keys. Removing the last dependency removes the `needs` line. A new job is a text block at the end of `jobs:` with the sibling jobs' indentation. Deleting a job cuts its range (with leading comments) and cleans up `needs`. Everything else is untouched. No edits → the original string, no serialization.
3. Cross-file graph: entry files are parsed only for `uses: {owner}/{repo}/.github/workflows/<file>@ci` edges → the file's frame. Layout: elkjs with file groups; coordinates from `ci-graph.json` if present.
4. New/deleted files live in the store next to texts (`deleted` set; a new file has original `""`), and both go to sessionStorage. Publish groups changes by branch; each branch is written separately, then the tree is reloaded and the other branches' edits are rebased onto it.
5. Before publishing: validation (`@actions/workflow-parser` + cycles + references) and unified diff.

### 8.2 Server (`POST /publish`)

Input (Zod): `{ branch, files: [{ path, content | null }], baseHead, mode: "commit" | "pr", message }`. `null` = delete the file. `branch` ∈ `ci`, default branch (read by the Worker via `GET /repos/{o}/{r}`), `release`; default `ci`.

1. Checks: `branch` is writable, each `path` ∈ `.github/workflows/*.y(a)ml` (or `.github/ci-graph.json` for `ci`), size ≤ limit, YAML parses, `needs` is acyclic. The written ref is computed on the server: `branch` or `ci-edit/<login>-<ts>`. The client passes only one of the three allowed branch names, never a free ref.
2. `mode=commit`: GraphQL `createCommitOnBranch` with `branch`, `expectedHeadOid: baseHead`, `fileChanges.additions[{path, contents: base64}]` and `deletions[{path}]`, all files in one commit. If HEAD ≠ `baseHead`, GitHub rejects the mutation and the Worker returns `409 stale` with the current HEAD.
3. Refused by branch rules → `409 protected`, the SPA offers a PR.
4. `mode=pr`: `POST git/refs` creates `ci-edit/...` from `baseHead` → `createCommitOnBranch` into it → `POST pulls` with base `branch`. Response: PR URL. A manual retry resumes instead of repeating: the Worker lists the user's own `ci-edit/<login>-<ts>` branches (all pages) and, for a tip commit authored by the user on `baseHead` with the same title and files, returns its open PR or opens the missing one; a branch of the user's still on `baseHead` is reused for the commit. After its own commit the Worker lists the branches again and opens the PR only on the earliest matching commit, so overlapping requests for one edit end with one PR. Nothing is retried automatically and no branch is deleted.
5. Commits are signed by GitHub and authored by the user.

Why not the Contents API `PUT`: it only checks the file's blob SHA, not the branch HEAD. The branch could have moved through other files (e.g. a script the workflow depends on). `expectedHeadOid` checks the whole branch.

### 8.3 Spike on a test repo (before implementation, P0)

- `createCommitOnBranch` with an App user token: writes to `.github/workflows/*` with Workflows:write, refused without it, refused on a stale `expectedHeadOid`. Error shapes.
- Direct push forbidden by a ruleset on `ci`: error shape for switching to PR.
- Dispatch: `200` + `workflow_run_id` with API version 2026-03-10. Two parallel dispatches give different ids.
- `run.referenced_workflows[].sha`, `job.workflow_sha`, check run name format, `result` artifact download from the Worker (spec §10, T1–T8).
- Octokit packages build and run on Workers.

## 9. Deploy

- Deploy via Cloudflare Workers Builds: the repo is linked to the Worker in the CF dashboard; build and deploy on push to the production branch, preview deploys for other branches. No manual `wrangler deploy` in CI.
- `wrangler.jsonc`: `assets` with `not_found_handling: "single-page-application"`, `main: worker/index.ts`, rate limit binding. Build command in CF: `pnpm i --frozen-lockfile && pnpm build`.
- Worker secrets in the CF dashboard: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_KEY` (32 bytes, base64).
- Two GitHub Apps: production and preview (own callback URL each). CF preview deploys get a separate domain; its callback is registered in the preview App.
- App settings: public, permissions from §6, webhooks off, expiring tokens on, callback `https://<domain>/auth/callback`, "Request user authorization during installation" on.
- The project's own CI (GitHub Actions): typecheck, Vitest, Playwright on the commit's own build (the required result), then Playwright against the preview URL when its `/version.txt` shows the PR head (push: the commit). It doesn't deploy.

## 10. Implementation order

| Phase | Scope | Done when |
|---|---|---|
| P0 | Spike §8.3, Vite + Worker + Hono skeleton, theme | all T-checks recorded |
| P1 | Sign-in: login/callback/logout, session, CSRF, rate limit | sign-in/out works, 401 → sign in again |
| P2 | Repo picker, "App not installed" screen | pagination, deep links |
| P3 | Actions: workflow list, run list with filters, run card, polling | status changes visible without reload |
| P4 | Dispatch form for `workflow_dispatch` workflows, jump via `workflow_run_id` | two parallel runs open their own run |
| P5 | Editor: graph of all files, `needs` via arrows, add/delete jobs, properties panel, YAML tab, pinned layout, validation, diff | spec A1–A3, A10, A11 pass on fixtures |
| P6 | Publish: multi-file commit/PR, stale/protected | spec A4, A7 |
| P7 | Full UI editing: new/delete workflow, triggers and inputs panel, job `uses`/`with`/`env`/steps, entry branch writes, empty states | spec A12–A15 |
| P8 | MCP server + OAuth for agents (§5.4) | an MCP client signs in, lists runs, dispatches; refresh works after 8 h |

## 11. Acceptance (Playwright + test org)

| # | Scenario |
|---|---|
| E1 | Two users with different permissions: each sees only their own private repos. Direct GET of the other's repo → 404. |
| E2 | Read-only user: run and publish buttons disabled. Direct POST dispatch/publish → GitHub refusal, passed through as 403/404. |
| E3 | A run status change is visible without reload within 10 s. |
| E4 | Two simultaneous runs each open their own run (different `workflow_run_id`, different cards). |
| E5 | Stale diff: user A opened a file, B committed to `ci`, A publishes → `409 stale`, B's commit intact, A's edits on screen. |
| E6 | No-op: open and save without edits is impossible; patch output = source byte-for-byte (unit). |
| E7 | Connecting two jobs: diff only in `needs` on a fixture with comments, anchors, expressions, unknown fields, `strategy.matrix`, `concurrency` (unit). |
| E8 | A cycle is rejected on the canvas and on the server. |
| E9 | In Playwright, install a registration stub before page load. Check discovery, execution, form metadata, cleanup on navigation and expiry, and no duplicates on remount. Check the fallback APIs, rejection and unsupported browsers. |

YAML unit fixtures: anchors/aliases/merge keys, flow style `needs: [a, b]`, block style, `needs: a`, CRLF, no trailing `\n`, comments inside `needs`.

## 12. Decisions that change the architecture

1. **All GitHub calls go through the Worker.** Follows from "token never in JS". The frontend never calls api.github.com directly.
2. **Writes via GraphQL `createCommitOnBranch`, not the Contents API.** Only it gives an atomic branch HEAD check (`expectedHeadOid`). Confirm in the spike.
3. **No installation token or App private key in the Worker.** User token only.
4. **Deploy via Cloudflare Workers Builds** (repo linked to the Worker), not from GitHub Actions.
