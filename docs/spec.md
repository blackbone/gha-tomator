# Spec: GitHub Actions web panel

Status: draft for the implementing agent. Full scope, no MVP split. Technical plan: [tech-plan.md](tech-plan.md).
GitHub limits checked against the docs on 2026-12-10 (see §11).

## 1. Goal and scope

A stateless web panel with two sections:

1. **Actions**: runs per workflow file, like GitHub's Actions tab. Workflows with `workflow_dispatch` get an input form. Plus a run card.
2. **DAG**: a graph of jobs across all workflow files (`ci` and the entry points in `master`/`release`). Everything that makes up the CI is editable from the UI: workflow files (create, delete), triggers (`on:`), dispatch/call inputs, jobs (add, delete, fields, `uses`/`with`/`secrets`, env, steps), `needs` by drawing arrows. Publish as a commit or a PR, per branch (`ci`, default branch, `release`).

GitHub stores the configs, runs the jobs, and stores runs, logs and artifacts. The panel has no DB, queues, runners or storage. Every action uses the current user's GitHub App user access token. There is no shared privileged token (PAT, installation token).

Out of scope: streaming console logs (logs open via GitHub links), webhooks/SSE (only if polling stops keeping up), GHES, PRs from forks, editing product files (the editor writes only `.github/workflows/*` on entry branches), reproducing past runs. UI reference: [docs/ui/](ui/README.md) (copy of the [live mockup](https://claude.ai/artifact/5xuo5bALhbwCArJp3yLh6S)). The mockup is the reference for layout and copy; this spec wins on behavior.

## 2. References: what we take and what we don't

| Reference | Take | Don't take |
|---|---|---|
| [workflow-editor.com](https://workflow-editor.com/), [repo](https://github.com/timoa/workflow-editor) (MIT, React Flow) | Large canvas with zoom/pan, jobs as nodes, `needs` as arrows, properties panel for the selected job. Canvas components can be used as a base. | The YAML serializer (`serializeWorkflow.ts`): for jobs with `uses` it drops everything except `name/needs/permissions/if/uses/with/secrets`, losing `strategy` and `concurrency`. In the original, `needs` is edited in the panel; ours uses arrows on the canvas. |
| [Repo Fleet](https://repofleet.ai/features) | Repo/branch picker, protection against a stale file version, commit or PR. We add a mandatory diff. | Cards instead of a graph, its own storage of bindings. |
| [GitHub Run workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) | Branch picker, form from `workflow_dispatch.inputs`, jump to the exact run via `workflow_run_id` from the [dispatch API response](https://docs.github.com/en/rest/actions/workflows?apiVersion=2026-03-10#create-a-workflow-dispatch-event). From the run: jobs, log links, artifacts. | Finding the run by "latest started". |

## 3. Branch model

| Branch | Contents | Triggers |
|---|---|---|
| `ci` (orphan, no product code) | Reusable workflows (`on: workflow_call`) in `.github/workflows/`, helper scripts in `scripts/` | No product `push`/`pull_request`. A push to `ci` does not start a build. Optional `ci-lint.yml` on `push: branches: [ci]`, lint of YAML/scripts only. |
| `master` (default) | Thin entry points: `checks.yml` (auto), `build.yml` (manual) | `push`, `pull_request`, `workflow_dispatch` |
| `release` | Same thin entry points | same |

Rules:

- Reusable workflows must live in `.github/workflows/`. Calling one from another branch requires the full path `{owner}/{repo}/.github/workflows/{file}@ci`. The `./...` form takes the file from the same commit, so it doesn't fit.
- `workflow_dispatch` only fires if the workflow exists on the default branch. So `build.yml` must be in `master` even when it runs on `release`. A run on `release` uses the file version from `release`.
- `uses:` does not accept expressions. The `@ci` ref is fixed in the entry point. The CI version can't be swapped per run through an input.
- Entry files hardcode `owner/repo`. They need editing if the repo is renamed.
- Entry files are edited in the same editor as `ci` files: triggers, inputs, caller jobs. A write to an entry branch is a separate commit (or PR) on that branch, since a commit belongs to one branch.
- A run object in the API has no dispatch inputs. Manual entry workflows put every input into `run-name`; the UI shows `display_title`. Without that, past runs show no parameters. The editor warns when a `workflow_dispatch` workflow's `run-name` doesn't reference all inputs.

### 3.1 Three identifiers of a result

The run card shows separately:

| What | Source |
|---|---|
| Product source ref and SHA | `run.head_branch`, `run.head_sha` |
| CI SHA (reusable workflow version) | `run.referenced_workflows[].sha` (API), inside a job `job.workflow_sha` |
| Build result and its version | The build uploads a small artifact `result` containing `result.json` (e.g. `{"version": "…"}`). The Worker downloads that zip and returns the JSON. Which fields go there is open (§12). |

Job outputs and step summaries are not available through the REST API, so they can't be the source.

CI scripts come from the same SHA as the reusable workflow: a second checkout into `.ci/` with `ref: ${{ job.workflow_sha }}`. Product code is `actions/checkout` without `ref`, i.e. the caller's `github.sha`.

## 4. File layout

```
# branch ci (orphan)
.github/workflows/
  checks.yml          # workflow_call: lint, test
  build.yml           # workflow_call: build, package, upload-artifact
  ci-lint.yml         # optional: push to ci → lint only
scripts/
  build.sh
  test.sh
  result.sh

# branches master and release
.github/workflows/
  checks.yml          # push + pull_request → checks.yml@ci + gate
  build.yml           # workflow_dispatch → build.yml@ci
```

### 4.1 Minimal YAML

`ci:.github/workflows/build.yml`

```yaml
name: build (reusable)
on:
  workflow_call:
    inputs:
      target: { type: string,  required: true }
      debug:  { type: boolean, default: false }
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4                 # product @ github.sha
      - uses: actions/checkout@v4                 # CI scripts
        with:
          ref: ${{ job.workflow_sha }}
          path: .ci
          sparse-checkout: scripts
      - run: .ci/scripts/build.sh "${{ inputs.target }}"
        env: { DEBUG: "${{ inputs.debug }}" }
      - run: |
          echo "product: ${{ github.sha }}" >> "$GITHUB_STEP_SUMMARY"
          echo "ci: ${{ job.workflow_sha }}" >> "$GITHUB_STEP_SUMMARY"
      - run: .ci/scripts/result.sh > result.json   # {"version": "...", ...}; fields: §12 open item 1
      - uses: actions/upload-artifact@v4
        with: { name: result, path: result.json, retention-days: 90 }
```

`ci:.github/workflows/checks.yml`

```yaml
name: checks (reusable)
on: workflow_call
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with: { ref: "${{ job.workflow_sha }}", path: .ci, sparse-checkout: scripts }
      - run: .ci/scripts/test.sh lint
  test:
    needs: lint
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with: { ref: "${{ job.workflow_sha }}", path: .ci, sparse-checkout: scripts }
      - run: .ci/scripts/test.sh unit
```

`master|release:.github/workflows/checks.yml`

```yaml
name: checks
on:
  push:         { branches: [master, release] }
  pull_request: { branches: [master, release] }
concurrency:
  group: checks-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  ci:
    uses: OWNER/REPO/.github/workflows/checks.yml@ci
    secrets: inherit
  gate:                       # name = old required check name
    name: test
    if: always()
    needs: ci
    runs-on: ubuntu-latest
    steps:
      - run: test "${{ needs.ci.result }}" = success
```

`master|release:.github/workflows/build.yml`

```yaml
name: build
on:
  workflow_dispatch:
    inputs:
      target: { type: choice, options: [linux, windows, macos], required: true }
      debug:  { type: boolean, default: false }
run-name: build ${{ inputs.target }} debug=${{ inputs.debug }} @ ${{ github.ref_name }}
jobs:
  build:
    uses: OWNER/REPO/.github/workflows/build.yml@ci
    with:
      target: ${{ inputs.target }}
      debug: ${{ inputs.debug }}
    secrets: inherit
```

Check runs for jobs from a reusable workflow are named `<caller job> / <called job>`, e.g. `ci / test`. This changes required check names, hence `gate` (§9). **Verify the format on a test repo** (T6).

## 5. Auth and permissions

### 5.1 Scheme

- One public GitHub App. A user installs it on their account or org and picks repositories.
- Sign-in via [user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app): `state` + PKCE (`S256`).
- Effective permissions = user permissions ∩ App permissions ∩ installation repositories (per the docs).
- The token lives 8 h. Browser session: no refresh token is kept, sign in again after expiry. Agents (MCP, §5.4): the refresh token is kept inside the agent's own encrypted refresh token, so the agent refreshes without signing in again (GitHub refresh token: 6 months, rotated on use).
- The token stays on the server (Worker), in an encrypted `HttpOnly` cookie. Never in JS, localStorage or logs.
- Installation tokens are not used at all, including as a fallback when a write is denied.

### 5.2 GitHub App permissions (repository)

| Permission | Level | Why |
|---|---|---|
| Metadata | read | mandatory; repo list, branches |
| Contents | write | read YAML from any ref; commit and create branches in `ci` |
| Workflows | write | any write to `.github/workflows/*` |
| Actions | write | read: runs, jobs, artifacts; write: dispatch |
| Pull requests | write | PRs to `ci` |

App webhooks are off.

### 5.3 Action matrix

| Action | User role in repo | App permissions | Checked by |
|---|---|---|---|
| View repo, runs, artifacts | read | Metadata, Actions:r | GitHub |
| Manual run (dispatch) | write | Actions:w | GitHub |
| Commit to `ci` | write + allowed by `ci` branch rules | Contents:w, Workflows:w | GitHub + server (ref/path) |
| PR to `ci` | write (branch in the same repo) | Contents:w, Workflows:w, PR:w | GitHub + server |

The UI hides or disables buttons based on the repo `permissions` from the API, with a "write access required" hint. That's only a hint: GitHub always makes the real decision, and 403/404/422 errors are shown as is.

### 5.4 Agents (MCP)

- Remote MCP server on the same Worker: `POST /mcp` (Streamable HTTP, JSON responses, stateless). No separate backend, no storage.
- Auth: MCP authorization (OAuth 2.1 + PKCE + dynamic client registration). The Worker is the authorization server for MCP clients and wraps GitHub App sign-in. The agent ends up with the same GitHub App user token and the same permissions as in the browser.
- Agents can discover the OAuth issuer and scope before sign-in using [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html). Site discovery identifies the origin. MCP discovery identifies `<origin>/mcp`. Both use the same Worker issuer and GitHub permissions.
- The user sees a consent page "Allow <client> (<redirect host>) to act on GitHub as you" before GitHub sign-in.
- Our access token = encrypted `{GitHub token, exp}` (8 h), our refresh token = encrypted `{GitHub refresh token}`. Refresh goes through the Worker to GitHub; both GitHub tokens rotate.
- Limits of the stateless design: an authorization code can't be strictly single-use (TTL 60 s + PKCE); our tokens can't be revoked one by one (revoke on GitHub or rotate `SESSION_KEY`); two concurrent refreshes with one refresh token: the second fails, the agent signs in again.
- Tools: `list_repos`, `list_workflows`, `list_runs`, `get_run` (jobs, steps, artifacts, `result.json`), `get_job_log` (tail), `get_file`, `get_ci_tree`, `dispatch`, `publish`. Same rules and checks as the UI (§5.3, §7).

### 5.5 API discovery

Before signing in, clients can discover the panel API and MCP server at `/.well-known/api-catalog` ([RFC 9727](https://www.rfc-editor.org/rfc/rfc9727#appendix-A.1)). Each entry links to an OpenAPI description, human-readable documentation and a health check. Discovery exposes no user or repository data. Existing operations still require authentication.

### 5.6 Search for Agents

Agents can search the public site without signing in or crawling it. `GET /.well-known/search?q={query}` returns matching passages with links to their public pages, most relevant first. A search with no matches says so. A missing or blank query returns 400 with instructions for using `q`. Signing in gives the same results. Searches never include account data, repository contents, runs, logs or credentials.

HTML pages advertise search in the head. Markdown pages carry the same instructions, endpoint, method and documentation in YAML front matter.

### 5.7 Browser agents (WebMCP)

On page load, even before sign-in finishes, a browser agent can call `get_panel_help` to learn what the panel does, how to sign in and where to find workflows and runs. This tool returns only public instructions. It never starts sign-in.

After sign-in the agent can search the repository picker, open a listed repository's Actions page, list its active workflows and filtered runs, and open a listed run. These tools follow the current screen and browser session. Leaving the screen or losing access removes its tools. No credentials or data from a previous session appear in results.

An agent can fill the commit SHA filter, Run workflow, New workflow and Add job forms when they are open. The user submits the form with the usual validation and permissions. Workflow and job edits stay local until the user publishes. OAuth consent and publishing remain manual.

## 6. Sections and UI flows

General: dark theme by default, light theme toggle. Dense tables, monospace SHAs, color for statuses and the Tomator mascot. Run list, run card and dispatch work on a phone. The editor is optimized for desktop.

Tomator is the red tomato robot from the gha-tomator GitHub App, with a green stem and a dark visor showing play and check symbols. Use the same mark in both themes. The signed-in header's home link pairs a 28 px mark with “gha-tomator”. On narrow screens the mark alone keeps that accessible name. Keep the GitHub symbol on GitHub actions such as signing in and opening the source. Keep mascots out of populated tables, graph nodes, logs and status labels. Decorative illustrations have no spoken label and never replace instructions. Use static artwork for reduced motion.

### Routes and transitions

| Screen | Route | Goes to |
|---|---|---|
| Landing | `/` | GitHub authorize → `/auth/callback` |
| Auth callback | `/auth/callback` | Repositories (has installations), App not installed (none), Sign-in error (denied / bad state) |
| Sign-in error | `/?error=…` | Landing / sign in again |
| App not installed | `/install` | GitHub App install page → back → Repositories |
| Repositories | `/repos` | Actions of the picked repo |
| Actions | `/:o/:r/actions/:workflow?` | Run card (open run, or after dispatch) |
| Run card | `/:o/:r/runs/:id` | Actions, GitHub logs/artifacts |
| DAG | `/:o/:r/editor` | Publish, Run card |
| Publish | `/:o/:r/editor/publish` | DAG (stale / back), PR on GitHub |

Header on repo screens: logo → Landing, repo switcher → Repositories, branch selector ("All branches" or one branch of the repo; used by DAG View), tabs DAG / Actions, theme toggle, user menu with sign out. From any screen: 401 or expired session → Landing, then back to the same URL after sign-in.

### 6.0 Sign-in and repo picker

While checking the initial session, center a blinking Tomator with an accessible "Loading…" status. Background refreshes leave the current screen in place.

1. Not signed in → "Sign in with GitHub" button. Center the 88 px mark over the top edge of the sign-in card, above the title. Keep the same placement on expiry and sign-in errors.
2. Signed in, no installations → "App not installed" screen with Tomator holding a wrench beside the installation guidance, an install link and a "Check again" button.
3. Installations exist → repos grouped by installation account: the user's personal account first, then organizations alphabetically. Each group shows its first repos with "Show all" (paginated per installation). Search filters across all groups. Links like `/:owner/:repo/...`. Your access level comes with the list. The "last run" column is loaded lazily only for rows on screen (one `runs?per_page=1` request per repo), cached in memory, not polled.
4. When a nonblank search has no matches across all groups, show one Tomator with a magnifying glass, "No repositories found" and "Clear search". Clearing restores the grouped list and focuses the search field. Wait for every installation and page to finish successfully. Keep errors and partial SSO access notices visible and suppress the no-match message for incomplete results.

### 6.1 Actions

One screen, no split between "checks" and "builds": GitHub itself makes no such distinction (every Actions job becomes a check run on its commit, whatever the trigger).

1. Left: list of workflows from the default branch (`GET actions/workflows`), "All workflows" on top. Each item shows file name and trigger badges parsed from its YAML.
2. Right: runs of the selected workflow, newest first, paginated. Columns: status, run name (`display_title`, carries the inputs) with `#run_number`, event, branch · SHA, CI SHA, actor, started, duration. Filters: branch, event, status, commit SHA (`head_sha`).
3. If the workflow has `workflow_dispatch`: a "Run workflow" form above the list. Branch picker (default branch by default); the form is built from `on.workflow_dispatch.inputs` of the file **on the selected branch**. Supports `string`, `boolean`, `choice`, `number`, `environment`. Required, default, description. Hidden without write access.
4. "Run" → POST dispatch → the response has `workflow_run_id` → navigate to `/:owner/:repo/runs/:id`.
5. Unknown POST outcome (timeout, network drop): no auto-retry. Message "Unknown whether the run was created" with a link to the workflow's run list. Retry only via an explicit button.
6. Auto-refresh (tech plan §7), last refresh time, stale data marker.
7. For a successfully loaded empty run list, show a sleeping Tomator and "No runs yet." With active filters show "No runs match." instead and keep one "Clear filters" action. Clearing filters preserves the selected workflow. Loading and errors never show the empty illustration.

### 6.2 Run card

Status, run name, product branch/SHA, CI SHA, build result from `result.json` (§3.1, after completion), jobs with statuses and steps (each job is also a check run on the commit, named `<caller job> / <called job>` for reusable workflows), artifacts (name, size, expiry, link), GitHub log links. While the run is active, refresh every 5–10 s.

The tab favicon normally shows Tomator. On a run card it reflects the current run: clock for queued or waiting, spinner for running, green check for success, red cross for failure (including timeouts), default mark for other conclusions. Distinguish states by shape at 16 px. Keep a static running symbol when motion is reduced or animation is unavailable. Follow the open run even in a background tab (technical plan §7). Reset to the default on navigation away, while a different run loads, on sign-out or when the run becomes unavailable.

External check apps (codeql etc.) and legacy commit statuses are not shown: they aren't Actions runs.

### 6.3 DAG

1. Pick a repo → load all `ci:.github/workflows/*.y(a)ml` and the entry files from the default branch and `release`, plus each branch HEAD SHA (`baseHead` for `ci`, `heads[branch]` for entry branches). A missing `release` branch is shown as "no release branch" and nothing can be added there.
2. Canvas: each file is a group frame, jobs are nodes, `needs` are solid arrows inside a file, `uses: …@ci` calls are dashed lines from a job to the called file's frame. Zoom/pan/minimap, "go to file" from the list on the left. A node shows id, name, `runs-on` or `uses`, badges for `matrix`, `concurrency`, `if`. Matrix size is shown only for a static matrix; a `fromJSON(...)` matrix shows "matrix (dynamic)". All files are editable with push permission (entry files included).
3. Layout: automatic (dagre) on each open, left to right: entry files in the left column, `ci` files in the column to the right, files stacked vertically within a column; jobs inside a file left to right. "Auto layout" uses the same rule. A "Pin layout" button writes coordinates to `ci:.github/ci-graph.json` in the same commit. If the file exists, the layout comes from it and new nodes are placed automatically.
4. "+ Job" in the selected file (or the first `ci` file): id, kind (`runs-on` job with a stub step, or a call of a `ci` workflow: `uses: OWNER/REPO/.github/workflows/<file>@ci` + `secrets: inherit`). "Delete job": the job's range is removed and its id is removed from `needs` of other jobs in the same file. If `needs.<id>.outputs` expressions reference it, deletion is blocked with a list of places.
5. Draw arrow A→B → B gets `needs: A`. Delete the arrow → removed. A cycle is rejected at connect time, with the cycle highlighted.
6. Properties panel (§6.4): the selected job, or the selected file (workflow settings and triggers) when no job is selected.
7. "YAML" tab: source text, manual editing (escape hatch). The graph rebuilds from the text.
8. "Publish" → screen: one section per branch with changes (`ci`, default branch, `release`). Each section: unified diff of each changed file, validation result, mode (commit / PR), commit message, its own "Write" button. Writing one branch keeps the unpublished edits of the others.
9. No changes (empty diff) → the write button is disabled.
10. Edit / View toggle next to "No changes" / "Publish…". View is the default on open. Edit is the current editor. View draws the same graph read-only (no toolbar edits, drag, connect or delete) as live CI state:
    - Each entry file frame and each job node is outlined in the color of its last run (last run of that workflow on the header's branch selection, any event): green success, red failure, grey cancelled/skipped, yellow queued/waiting/running. Running pulses yellow like a running job on GitHub; queued/waiting is yellow without pulse. The frame shows the run number, branch and short SHA of that run.
    - `ci` jobs take their status from the job named `<caller job> / <called job>` in the last run of the calling entry workflow; a `ci` frame takes the color of its latest such call.
    - Never-run workflows/jobs have no outline.
    - While any shown run is active, refresh like the Actions run list (tech plan §7).
    - Click on a frame or job opens a right side panel (in place of Properties) with the runs list of that workflow, same as Actions `?workflow=<id>` (for a `ci` file: runs of its calling entry workflows); a row opens the Run card.
11. External `uses` as graphs (read-only), in both Edit and View. "External" = any `owner/repo[/path]@ref` that is not one of the canvas's own `ci` files (other repos, and this repo at another ref).
    - Open: double-click a job whose `uses` is external, an "Open as graph" button next to an external `uses` (job or step) in the properties panel, and an "Open `owner/repo[/path]@ref`" field in the graph window. Local (`./…`) and `docker://` uses are not openable.
    - The graph window shows the opened target in place of the repo graph. Breadcrumbs at the top of the graph window: `<this repo>` › `owner/repo/path@ref` › … (one crumb per level). A crumb click goes back to that level; Esc goes one level up; the first crumb returns to the repo graph with its viewport and selection kept. Nested external `uses` inside an opened target open the same way, any depth.
    - Reusable workflow (`.github/workflows/*.y(a)ml`): one frame, jobs as nodes, `needs` arrows, same node look and LR auto layout as the repo graph.
    - Composite action (`runs.using: composite`): one frame named after the action, steps as nodes in order with arrows between consecutive steps. A step node shows its `name` (or `id`), and `uses` or the first line of `run`, plus an `if` badge.
    - JavaScript (`node*`) or Docker action: one node with `runs.using` and `main`/`image`.
    - The frame header lists inputs (name, required, default) and outputs of the target. Clicking a node shows its read-only properties (`with`, `env`, `run`, `if`) in the right panel.
    - Everything is read-only: no toolbar edits, drag, connect, delete, publish of external targets, no pinned layout (auto layout only).
    - Live state in View, the way GitHub shows it: only what really ran as part of this repo's runs, and only when the target's owner is the user or an organization of their installations (other owners: no outline). Statuses come from the last run of the calling entry workflow in this repo (header branch selection), never from runs in the target's own repo. Reusable workflow jobs take the status of the jobs GitHub names `<caller job> / <called job>` (each deeper level adds ` / <job>`). A composite, JavaScript or Docker action has no inner statuses in the API: its frame or node takes the status of the calling step. A target opened by ref (no caller in the path) has no live state.
    - Source: the Worker reads the file with the user's token (`contents/{path}?ref=`: the workflow file itself, or `{path}/action.yml`, then `action.yaml`) and returns its text; parsing is on the client, cached per `uses` string for the tab session. A `uses` without `@ref` is an error.
    - Errors (no access, not found, bad YAML, no `action.yml`/`action.yaml` at the path) show in the graph window with the breadcrumbs in place.

### 6.4 Editor panels and actions

When neither a file nor a job is selected, the properties panel shows Tomator in a hard hat above the existing instructions for jobs, files and dependencies. Selecting either replaces this hint with its properties.

Left column (file list):
- Sections: `ci · .github/workflows`, then one per entry branch (`<default> · entry points`, `release · entry points`). Each section has a "+" button (new workflow file in that branch). A changed file has a dot, a new one "new", a deleted one is struck through with "restore".
- Empty section hints: `ci` without workflows → "No reusable workflows yet. Add one to define jobs that entry points call." Entry branch without workflows → "No entry points: nothing runs on push or manually. Add one that calls a ci workflow."

"New workflow" dialog (from "+" in the list or "+ Workflow" in the toolbar):
- Branch (`ci` / default / `release`, only existing branches), file name (`[\w.-]+.yml`, must not exist), `name:`.
- `ci` → reusable template: `on: workflow_call`, one job `build` (`runs-on: ubuntu-latest`, checkout + CI scripts checkout with `ref: ${{ job.workflow_sha }}` as §4.1, stub `run`).
- Entry branch → entry template: trigger preset (push + pull_request on this branch, or manual `workflow_dispatch`), the `ci` workflow to call (picker of `ci` files), job `ci: uses: OWNER/REPO/.github/workflows/<file>@ci` + `secrets: inherit`.
- The file appears in the list and on the canvas, selected, unpublished until Write.

File panel (file selected, no job):
- `name`, `run-name` (scalar fields).
- Triggers: a toggle per common event with its settings: `push` (branches, tags, paths), `pull_request` (branches, paths, types), `workflow_dispatch` (inputs), `workflow_call` (inputs, secrets), `schedule` (cron list), plus a read-only list of other events found in the file ("edit in the YAML tab").
- Inputs table for `workflow_dispatch` / `workflow_call`: name, type (`string`, `boolean`, `choice`, `number`, `environment`; call: `string`, `boolean`, `number`), required, default, description, options (choice). Add, delete, reorder. Max 25 dispatch inputs. The `run-name` warning (§3) shows here.
- Entry file on a branch other than the default with `workflow_dispatch`: hint "manual runs need this file on <default> too" (§3).
- "Delete workflow" (confirm). Deleting a file that other files call via `uses` asks for confirmation with the list of callers.

Job panel (job selected):
- Scalar fields: `name`, `runs-on`, `if`, `timeout-minutes`, `uses` (with a picker of `ci` workflows for entry files), `environment`.
- `needs` chips (also arrows on canvas).
- Call job (`uses`): `with` key/value table (keys suggested from the called workflow's `workflow_call.inputs`, missing required inputs flagged), `secrets: inherit` toggle.
- `runs-on` job: `env` key/value table; steps list: each step shows `name` and `run` (multi-line) or `uses` + `with` table; add step (run / uses), delete, move up/down. Other step keys (`id`, `if`, `env`, `shell`, `working-directory`, `continue-on-error`) are kept as is.
- `uses` step: search button opens a GitHub Marketplace search (actions only). Picking a result sets `uses: owner/repo[/path]@version`, where version is the major tag of the latest release (`v4` for `v4.2.2`) when the repo has it, else the release tag, else the newest tag; required inputs without a default are added to `with` with empty values. For any `owner/repo[/path]@ref`, the inputs of its `action.yml`/`action.yaml` at that ref are suggested as `with` keys, required ones without a default flagged as missing.
  - Search: Marketplace has no public API. The Worker calls `github.com/marketplace?type=actions&query=…` with `Accept: application/json` (the JSON the Marketplace page itself uses: `results[]` with `name`, `description`, `slug`, `stars`, `isVerifiedOwner`, `externalUsesPathPrefix`). Unofficial: if it changes, the search box shows an error and manual `uses` editing still works.
  - Version and inputs: REST with the user's token (`tags`, `releases/latest`, `contents/…/action.yml?ref=`).
- Read-only facts: matrix, concurrency, permissions ("edit in the YAML tab").

Comments:
- Panel edits keep YAML comments: unchanged values keep their bytes and comments; a changed value keeps the comments above and after it; list items (steps) carry their comments when reordered; `key: # comment` stays on the key line.
- Editable comment (lines `# …` right above the item, same indent) for the file (top of file), each job, step, trigger event and input. Empty text removes the lines.

Toolbar: "+ Workflow", "+ Job", "Delete job", "Auto layout", "Pin layout". A disabled button shows its reason next to it, not only in a tooltip (e.g. "+ Job: add a workflow first").

Empty states:
- No `ci` branch: existing "Create ci branch" screen.
- `ci` exists, no files anywhere: the canvas shows a centered hint "Start with a reusable workflow in ci, then an entry point in <default> that calls it" with "+ Workflow" buttons for both.
- Nothing selected: the properties column lists what can be done ("click a job", "click a file frame to edit triggers", "drag from a job's right handle to another job to add needs").
- Read-only user: the same screens, inputs disabled, one "write access required" banner.

## 7. Publishing

### 7.1 Rules

- Writable branches: `ci`, the default branch and `release`. One write goes to one branch: directly, or through a temporary branch `ci-edit/<login>-<timestamp>` based on it and a PR to it. The editor never writes to any other branch. The server enforces this independently of the client (it reads the default branch name itself).
- Paths: `.github/workflows/*.yml|*.yaml` on any writable branch, `.github/ci-graph.json` only in `ci`. One commit can add, change and delete several files.
- Atomic HEAD check per branch: the commit is created against the expected HEAD of that branch (`baseHead`). If the branch has moved, the whole write is rejected. Writes to different branches are independent: there is no cross-branch atomicity, so the Publish screen writes them one by one and shows each result.
- Before writing: validation (YAML parse, workflow schema, acyclic `needs`, `needs` references existing jobs). Errors block the write.
- The source text is patched in place, by YAML node ranges. The file is never regenerated from the graph. Structured panel edits (triggers, inputs, `with`, `env`, steps) replace only the value of the edited key, serialized with the file's indentation and reusing the unchanged YAML nodes (with their comments and quoting); the rest of the file stays byte-for-byte.

### 7.2 What the editor changes

| Field | Edits | How |
|---|---|---|
| New workflow file | yes | template (§6.4), whole new file |
| Delete workflow file | yes | file deletion in the commit |
| `name`, `run-name` (top level) | yes | scalar value only |
| `on` | yes, triggers panel | the `on:` value is rebuilt from the panel, reusing unchanged nodes and their comments |
| Comments above file / job / step / event / input | yes | the comment lines above the item are replaced |
| `jobs.<id>.needs` | yes, via arrows | replace the value or insert/remove the `needs:` line |
| `jobs.<id>.name`, `if`, `runs-on`, `timeout-minutes`, `uses`, `environment` | yes | scalar only |
| `jobs.<id>.with`, `env`, `secrets: inherit` | yes | the value of that key is replaced |
| `jobs.<id>.steps` | yes, steps list | the `steps:` value is rebuilt, unknown step keys and comments are kept |
| New job | yes | insert a block at the end of `jobs:` (`runs-on` or `uses` kind) |
| Delete job | yes | remove the range + clean up `needs` |
| `.github/ci-graph.json` | yes | layout, written whole |
| Whole file | yes, YAML tab | user's manual text |
| Everything else (`strategy`, `matrix`, `concurrency`, `permissions`, `defaults`, comments outside edited values, anchors/aliases, unknown fields) | no | bytes untouched |

If a value is defined via alias/anchor/merge key, or in a flow style that can't be replaced in place, panel editing of it is blocked with a hint "edit in the YAML tab". There's no fallback to reformatting the file.

### 7.3 Write errors

| Situation | Behavior |
|---|---|
| Branch moved (HEAD ≠ `baseHead` of that branch) | Write rejected. Edits stay on screen. Buttons "Show new commits" and "Rebase edits onto new version" (re-apply the in-place patch to the fresh file, new diff). No silent merge. |
| Direct push forbidden by branch rules (typical for the default branch) | Offer a PR: create `ci-edit/...` from `baseHead`, commit there, PR to that branch. Link to the PR. |
| No write access / App lacks Workflows | Error with GitHub's reason, edits stay on screen. |
| Validation failed | Write blocked, list of errors linked to node/line. |
| Session expired | Sign in again. Unsaved edits are kept in the tab's `sessionStorage` (YAML text only, no tokens). |
| Network/5xx | Manual retry. Retrying a commit is safe: if the write already went through, the retry is rejected by `baseHead`. Retrying a PR is safe: it continues from the step that already went through (branch, commit or PR) and never opens a second PR for the same edit. |

## 8. General errors and states

- 401 → sign in again. 403/404 on a private repo → "no access or App not installed on this repo".
- 403 with `X-GitHub-SSO: required; url=…` (SAML SSO org) → "authorize your token" with GitHub's authorize link; `partial-results` on a list → per-org "Authorize for <org> (SAML SSO)" notice in the repo picker.
- 429/secondary rate limit → show time until retry, pause polling per `Retry-After`/`x-ratelimit-reset`.
- Stale data: "updated N s ago" label; on refresh error, a yellow marker.
- Offline: polling paused, refresh immediately when the network comes back.

## 9. Migration without double runs

0. Inventory: current workflows in `master`/`release`, their triggers, and the exact names of required checks (branch protection and rulesets).
1. Create orphan `ci` with reusable workflows and `scripts/`. Only `workflow_call` (plus optional `ci-lint.yml`). Add a ruleset on `ci` allowing direct push for write users.
2. Test on branch `ci-migration-test` off `master`: entry files with `on: push: branches: [ci-migration-test]`. Old workflows filtered to `[master, release]` don't start there. Compare results, check run names, artifacts.
3. Switch `master` in one commit: replace the old files with entry files using the same file names and `name:`. Add a `gate` job named after each old required check. One commit means each push sees only one set of workflows.
4. Same for `release` (cherry-pick the same commit).
5. Open PRs: `pull_request` takes workflows from the merge commit, so after the switch they pick up the new entries. Old PRs may need a rebase.
6. Later, optionally: move required checks to the new names (`ci / test`) and drop `gate`. Add the new ones to the ruleset first, wait for green, then remove the old ones.
7. Rollback: revert the switch commit.

## 10. Acceptance

| # | Check |
|---|---|
| A1 | Open a file and save without edits: writing is impossible (empty diff). If a write is forced (test), the file in `ci` is byte-identical. |
| A2 | Connect two jobs: the diff changes only the `needs` line/value of the target job. Comments, anchors, expressions, unknown fields, `strategy.matrix`, `concurrency` stay byte-for-byte. |
| A3 | A cycle (A→B→A, and longer) is rejected on the canvas, and blocks the write when made by manual YAML edit. |
| A4 | A user without write can't publish: the UI blocks it, and a direct API call is refused by GitHub. |
| A5 | A push to `master` and `release` runs checks on that same SHA (`run.head_sha` = pushed SHA). A push to `ci` doesn't start a build. |
| A6 | A manual build receives its parameters. Two parallel runs each open their own run (different `workflow_run_id`). |
| A7 | A stale `baseHead` doesn't overwrite someone else's commit in `ci`. |
| A8 | The run card shows product SHA, CI SHA and build result (from `result.json`) separately, and the run name with inputs. |
| A9 | Required checks on `master` don't break after the switch (§9). |
| A10 | Adding a job changes only the inserted block in the diff; deleting changes only the job's range and `needs` of referencing jobs. |
| A11 | The graph shows all `ci` files and calls from entry files. |
| A12 | A new repo with an empty `ci`: a reusable workflow and an entry point calling it are created from the UI only, published (ci commit + entry branch commit or PR), and the entry point runs. |
| A13 | Editing triggers or inputs changes only the `on:` value in the diff; adding a step changes only `steps:` of that job. Comments in those values survive the edit. |
| A14 | Publishing `ci` keeps unpublished entry branch edits, and the reverse. A stale entry branch is rejected like a stale `ci`. |
| A15 | The server refuses a write to any branch other than `ci`, the default branch and `release`, and `ci-graph.json` outside `ci`. |
| A16 | Signed out, fetch the catalog and follow all three links for each API. Each GET returns 200 with the advertised content. `GET /api/me` and `POST /mcp` still return 401 without credentials. |
| A17 | Search for `manual builds` and get a 200 Markdown response with a matching homepage excerpt and link. An unrelated query returns no matches. Verify the search marker and matching discovery fields in HTML and Markdown without executing JavaScript. |
| A18 | Fetch both public resource documents without credentials. Verify the resource matches each discovery URL, the issuer matches the authorization server metadata and both advertise `mcp`. Follow the `POST /mcp` 401 challenge to the MCP document. |
| A19 | Load the signed-out page in a WebMCP browser and call the public tool without clicking. Sign in, search for a repo and open a run. Verify form parameters follow the visible fields and filling a form alone never starts a run. After session expiry only public help remains. |
| A20 | With mocked GitHub: open an external reusable workflow from a job, a composite action from a step and a JS action by ref. Each shows the right graph read-only; a nested `uses` opens one level deeper; breadcrumbs and Esc return level by level to the repo graph with its viewport kept. A missing file shows the error in the graph window. |
| A21 | With mocked GitHub, in View: a reusable workflow of the user's own org opened from a caller job shows the statuses of the caller run's `<caller job> / <called job>` jobs; a composite action opened from a step takes that step's status; the same workflow under a foreign owner, and any target opened by ref, has no outline. No request goes to the target repo's runs. |

Pre-implementation checks (on a test repo):

- T1. `createCommitOnBranch` with an App user token writes to `.github/workflows/*` (needs Workflows:write) and rejects a stale `expectedHeadOid`.
- T2. The error for a protected branch and its shape, to switch to the PR flow.
- T3. Dispatch with `X-GitHub-Api-Version: 2026-03-10` returns `200` and `workflow_run_id`.
- T4. `run.referenced_workflows[].sha` = `ci` SHA for reusable workflows.
- T6. Check run name format for jobs from reusable workflows.
- T7. `job.workflow_sha` is available in `with:` of the checkout step.
- T8. The Worker can download the `result` artifact zip with the user token and read `result.json`.

(T5, re-run pinning, dropped: reproducing past runs is out of scope.)

## 11. GitHub limits check (docs, 2026-12-10)

| Claim | Status | Source |
|---|---|---|
| Dispatch returns `200` with `workflow_run_id`, `run_url`, `html_url` | confirmed by docs (API 2026-03-10) | [REST workflows](https://docs.github.com/en/rest/actions/workflows?apiVersion=2026-03-10#create-a-workflow-dispatch-event) |
| Up to 25 inputs for `workflow_dispatch` | confirmed | same, [Manually run](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) |
| Dispatch: App user token needs Actions:write | confirmed | REST workflows |
| Manual workflow must be on the default branch | confirmed | Manually run |
| Calling another ref only via `{owner}/{repo}/path@ref`; `./` = same commit | confirmed | [Reuse workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) |
| Up to 10 nesting levels, up to 50 unique reusable workflows per file | confirmed | [Reusable reference](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations) |
| A job with `uses` allows `strategy`, `concurrency`, `needs`, `if`, `permissions`, `secrets`, `with`, `name` | confirmed | Reusable reference |
| The `github` context in a reusable workflow belongs to the caller | confirmed | Reusable reference |
| `job.workflow_sha` / `job.workflow_ref` give the reusable workflow version | confirmed (since 2026-09, not on GHES) | [Changelog 2026-09-03](https://github.blog/changelog/2026-09-03-github-actions-early-september-2026-updates) |
| App token: intersection of user and App permissions; 8 h; PKCE `S256` only | confirmed | [User access token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) |
| A 304 via ETag doesn't count against the primary rate limit for authorized requests | confirmed | [REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) |
| Writing to `.github/workflows` requires the Workflows permission | well known, verify in T1 | — |
| Check run names `caller / called` | from experience, verify in T6 | — |
| `referenced_workflows` in the run object | per API schema, verify in T4 | — |
| A run object has no dispatch inputs | known API gap, hence `run-name` | REST runs schema |
| Job outputs and step summaries are not exposed via REST | known API gap, hence `result.json` artifact | REST jobs schema |
| Artifact download returns a redirect to a short-lived URL | confirmed by REST artifacts docs, verify fetch from Worker in T8 | REST artifacts |

## 12. Decisions

Agreed:
- Direct push to `ci` for users with write; a PR is offered if branch rules forbid the push.
- Full scope: graph across all files, add/delete jobs, pinned layout.
- No reproduction of past runs.
- Build result comes from a `result.json` artifact; past run parameters come from `run-name`.

Open:
1. Which fields go into `result.json` (version, deploy URL, anything else) and how `result.sh` gets the version.
2. `pull_request` in entry `checks.yml`, or `push` only (needed if required checks must run on PRs).

## Assumptions

Tomator illustrations use the existing GitHub App artwork. Only the open run card continues refreshing in the background. Browser throttling can delay the favicon update.

Both APIs run on the same Worker and share a health check. It reports whether the Worker can respond, without contacting GitHub.

Site search covers the public text of the sign-in page and public documentation as it is published. OAuth transactions and signed-in views are excluded.

The `mcp` scope names the existing agent grant for MCP and its backing API. Clients that omit the scope retain the same access. GitHub App permissions and user consent still limit that access.

Browser agents use the current tab's permissions. Remote MCP (§5.4) and public search (§5.6) keep their existing behavior.
