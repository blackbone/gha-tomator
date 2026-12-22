<h1 align="center">
  <img src="branding/gha-tomator-github-app.png" width="112" height="112" alt=""><br>
  gha-tomator
</h1>

<p align="center">
  Run GitHub Actions, inspect failures, and edit workflows as a graph.
</p>

<p align="center">
  <a href="https://github.com/apps/gha-tomator/installations/new"><img src="branding/readme/install.svg" alt="Install on GitHub" height="44"></a>
  &nbsp;
  <a href="https://gha-tomator.uprt.dev/"><img src="branding/readme/open.svg" alt="Open panel" height="44"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick&nbsp;start</a> ·
  <a href="#features">Features</a> ·
  <a href="#mcp">MCP</a> ·
  <a href="#local-development">Local&nbsp;development</a> ·
  <a href="#deployment">Deployment</a> ·
  <a href="#security">Security</a>
</p>

![DAG editor showing preview.yml on main calling release.yml on ci, with the unit test job selected](branding/readme/editor.png)

## Quick start

1. [Install the GitHub App](https://github.com/apps/gha-tomator/installations/new) on your account or organization. Choose the repositories you want to use.
2. [Open the panel](https://gha-tomator.uprt.dev/), sign in with GitHub, and select a repository.
3. In **Actions**, select a workflow to see its runs. If it supports `workflow_dispatch`, choose **Run workflow**, pick a branch, and fill in the inputs.

**Using an organization?** If you need approval, request installation and ask an owner to review it under **Settings → GitHub Apps → Pending requests**. If the organization uses SAML SSO, authorize your GitHub session for it before opening the repository.

## Features

| In the panel | What you can do |
| --- | --- |
| **Actions** | Filter runs by workflow, branch, event, status, or commit SHA. Start a manual run and jump straight to it. |
| **Run details** | Find the failed job, open its logs on GitHub, and download artifacts from the run. |
| **DAG** | See the last run of every workflow and job on the graph; in Edit, draw dependencies between jobs, edit steps and inputs, and switch between the graph and YAML. |
| **Publish** | Review the diff for each branch, then commit directly or open a pull request. |

The editor keeps reusable workflows on a separate `ci` branch. In the example above, `preview.yml` on `main` calls `release.yml@ci`. The build runs first, then three checks run in parallel. Deployment waits for all three.

If your repository has no `ci` branch, the editor offers to create one. You can browse and run workflows in **Actions** without creating it.

## MCP

To use gha-tomator from an agent, add this remote MCP server to a client that supports OAuth and dynamic client registration.

```text
https://gha-tomator.uprt.dev/mcp
```

Sign in with GitHub when prompted. Try asking _“Which job failed in the latest run on main, and what did its log say?”_ The server can also start runs and publish workflow changes with your GitHub permissions.

## Local development

The React app and Cloudflare Worker run together under Vite. You need Node.js, pnpm, and a separate [development GitHub App](#github-app).

```sh
pnpm install
cp .dev.vars.example .dev.vars
openssl rand -base64 32
```

Paste the generated value into `SESSION_KEY` in `.dev.vars`. Fill in `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_APP_SLUG` from your development App. This file is gitignored and overrides `wrangler.jsonc` locally.

Run `pnpm dev` and open [localhost:5173](http://localhost:5173).

### GitHub App

[Create a GitHub App](https://github.com/settings/apps/new) for each environment you run. Use `http://localhost:5173` as the local origin.

| Setting | Value |
| --- | --- |
| Callback URL | `<origin>/auth/callback`, e.g. `http://localhost:5173/auth/callback` |
| Expire user authorization tokens | On |
| Request user authorization (OAuth) during installation | On |
| Webhook | Off |
| Repository permissions | **Read** metadata. **Read and write** contents, workflows, actions, and pull requests. |
| Account and organization permissions | None |
| Who can install this GitHub App? | Any account for a public installation |

Copy the client ID, generate a client secret, and note the slug from `https://github.com/apps/<slug>`. Install your App on a test repository at `https://github.com/apps/<slug>/installations/new`. See the [permission matrix](docs/tech-plan.md#6-github-app-permission-matrix) for how the panel uses each permission.

### Tests

```sh
pnpm test
pnpm exec playwright install chromium   # once
pnpm e2e                                # builds and serves on port 4173
```

To test a deployed Worker instead, set `BASE_URL` to its origin before running `pnpm e2e`.

[CI](.github/workflows/ci.yml) requires the suite to pass against the commit's own build. It also tests `PREVIEW_URL` when the preview's `/version.txt` matches the PR head or pushed commit. Workers Builds writes this file from `WORKERS_CI_COMMIT_SHA`. A mismatch skips only the preview run and posts a notice.

## Deployment

In Cloudflare, go to **Workers & Pages → Create → Import a repository** and link this repo. Workers Builds handles deployment separately from GitHub Actions.

| Setting | Production | Preview |
| --- | --- | --- |
| Worker | `gha-tomator` | `githubkins-preview` |
| Branch | `main` | Branch under test |
| Builds for non-production branches | Off | Off |
| Build command | `pnpm i --frozen-lockfile && pnpm build` | Same as production |
| Deploy command | `npx wrangler deploy` | `npx wrangler deploy` |
| Build variable | — | `CLOUDFLARE_ENV=preview` |
| GitHub App | Production App | Preview App |

**Turn off builds for non-production branches on both Workers** under **Settings → Build → Branch control**. Otherwise the production Worker can build previews with production credentials and an unregistered callback URL.

Use a fixed preview URL so the callback matches the preview App registration. For example, register `https://githubkins-preview.<your-subdomain>.workers.dev/auth/callback` and set the repository variable `PREVIEW_URL` to the same origin. Each additional preview origin requires its own callback URL.

### Worker configuration

- Set `GITHUB_APP_SLUG` in [wrangler.jsonc](wrangler.jsonc) under `vars` and `env.preview.vars`. Deployments overwrite dashboard-only changes.
- In **Settings → Variables and Secrets**, add `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `SESSION_KEY` for each Worker. Generate a different session key per Worker with `openssl rand -base64 32`.
- For [Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/), generate a separate Ed25519 key per Worker. Run the following once for production and substitute the preview Worker's name for preview. Running it again rotates the public key.

```sh
openssl genpkey -algorithm Ed25519 -outform DER | openssl base64 -A | pnpm exec wrangler secret put WEB_BOT_AUTH_KEY --name gha-tomator
```

### Manual deployment

```sh
pnpm run deploy --dry-run              # check the package without publishing
pnpm run deploy                        # production
CLOUDFLARE_ENV=preview pnpm run deploy  # preview
```

The build runs TypeScript checks, bundles with Vite, and writes the Worker configuration to `dist/`. Set `CLOUDFLARE_ENV` at build time and let Wrangler use the generated configuration without `--env`. Each build also regenerates `/sitemap.xml` from the client HTML entries and writes its production URL to `/robots.txt`.

## Security

GitHub stores workflows, runs, logs, and artifacts. The panel has no database or runners. Access is limited to the repositories selected during installation and the permissions **both you and the App** have on each repository.

- **Browser sessions** keep the GitHub access token in an encrypted `HttpOnly` cookie for up to eight hours. Browser JavaScript cannot read it. The Worker keeps no browser refresh token and never logs access tokens.
- **MCP clients** hold encrypted tokens containing the GitHub credentials needed to refresh a session.
- **Worker secrets** stay in Cloudflare or in the local `.dev.vars` file. The App client secret exchanges the sign-in code for a token. `SESSION_KEY` encrypts the cookie. The panel requires no personal access token, installation token, or GitHub App private key.
- **Web Bot Auth** uses `WEB_BOT_AUTH_KEY` (base64 PKCS#8) to sign the public JWKS at `/.well-known/http-message-signatures-directory` and outgoing HTTPS Marketplace searches. Without the key, the directory returns 503 and searches run unsigned. GitHub API calls, OAuth exchanges, and downloads never use this key.

## Documentation

[Product spec](docs/spec.md) · [Technical plan](docs/tech-plan.md) · [UI mockups](docs/ui/README.md)

<details>
<summary>Projects and references</summary>

- [workflow-editor.com](https://workflow-editor.com/) ([source](https://github.com/timoa/workflow-editor)) inspired the React Flow canvas and `needs` arrows. Its YAML serializer drops `strategy` and `concurrency` on `uses` jobs, so the editor uses its own.
- [FlowForge](https://github.com/cybertron288/flowforge) inspired the use of GitHub Marketplace JSON for action search. We also evaluated [ecosyste.ms](https://packages.ecosyste.ms/), whose API lacked text search.
- [Repo Fleet](https://repofleet.ai/features) informed repository and branch selection, stale-file protection, and the choice between a commit and a pull request.
- [GitHub's Run workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) informed the branch picker and input form.

</details>
