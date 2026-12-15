# gha-tomator

A stateless web panel for GitHub Actions: runs per workflow with a `workflow_dispatch` form and run cards, plus a CI editor that shows jobs across workflow files as a graph and publishes changes to the `ci` branch as a commit or a PR. GitHub stores everything; the panel (a React SPA served by a Cloudflare Worker) acts only with the signed-in user's GitHub App user token. Spec: [docs/spec.md](docs/spec.md), technical plan: [docs/tech-plan.md](docs/tech-plan.md), UI mockups: [docs/ui/](docs/ui/README.md).

## Projects we looked at

- [workflow-editor.com](https://workflow-editor.com/) ([repo](https://github.com/timoa/workflow-editor)): React Flow canvas, jobs as nodes, `needs` as arrows. Reference for the graph editor; its YAML serializer is not used (drops `strategy`/`concurrency` on `uses` jobs).
- [FlowForge](https://github.com/cybertron288/flowforge): visual GitHub Actions editor. Source of the idea to query Marketplace's own JSON (`github.com/marketplace?type=actions` with `Accept: application/json`) for action search.
- [ecosyste.ms](https://packages.ecosyste.ms/) (GitHub Actions registry): evaluated for action search, rejected (no text search in the API).
- [Repo Fleet](https://repofleet.ai/features): repo/branch picker, stale-file protection, commit or PR.
- [GitHub "Run workflow"](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow): branch picker and `workflow_dispatch` input form.

## Local development

```sh
pnpm i
cp .dev.vars.example .dev.vars
openssl rand -base64 32   # paste as SESSION_KEY in .dev.vars
pnpm dev                  # http://localhost:5173
pnpm test
pnpm exec playwright install chromium   # once
pnpm e2e                  # builds, serves on :4173, runs e2e/; BASE_URL=<url> pnpm e2e targets a deployed Worker
```

CI (`.github/workflows/ci.yml`) runs the suite against the commit's own build; that run is the required result. It then runs it again against the repository variable `PREVIEW_URL` (`https://githubkins-preview.<your-subdomain>.workers.dev`), only when the preview's `/version.txt` (written by Workers Builds from `WORKERS_CI_COMMIT_SHA`) shows the PR head, or the pushed commit; otherwise it skips that run with a notice.

Fill `.dev.vars` with the client ID and client secret of your **dev** GitHub App (see below), and set `GITHUB_APP_SLUG` to its slug. `.dev.vars` is gitignored and overrides `vars` from `wrangler.jsonc`.

## GitHub App

Create one App per environment: dev (`http://localhost:5173`), preview and production. In GitHub: Settings → Developer settings → GitHub Apps → New GitHub App.

- **Public**: "Any account" can install it.
- **Callback URL**: `<origin>/auth/callback`, e.g. `http://localhost:5173/auth/callback`.
- **Expire user authorization tokens**: on.
- **Request user authorization (OAuth) during installation**: on.
- **Webhook**: off (uncheck "Active").
- **Repository permissions** ([tech-plan §6](docs/tech-plan.md#6-github-app-permission-matrix)): Metadata read, Contents write, Workflows write, Actions write, Pull requests write. No account or organization permissions.

Then copy the Client ID, generate a client secret, and note the App slug (the last part of `https://github.com/apps/<slug>`). Don't generate a private key: the panel doesn't use one.

### Installing

- **Personal account**: open `https://github.com/apps/<slug>/installations/new`, pick your account and the repositories.
- **Organization**: an org owner installs the App the same way and picks the repositories. A member who isn't an owner can only request the installation; an owner approves it under the org's Settings → GitHub Apps → Pending requests. If the org uses SAML SSO, each user must also authorize their session for that org on GitHub, or its repositories return 403/404.

Access in the panel = what the user can do in the repository ∩ the App permissions ∩ the repositories selected in the installation.

## Deploy: Cloudflare Workers Builds

Deploys run in Cloudflare, not in this repo's CI. In the Cloudflare dashboard: Workers & Pages → Create → Import a repository, then link this repo.

| Setting | Production Worker `gha-tomator` | Preview Worker `githubkins-preview` |
|---|---|---|
| Branch (Settings → Build → Branch control) | production branch (`main`) | branch you deploy for testing |
| Builds for non-production branches | **off** | **off** |
| Build command | `pnpm i --frozen-lockfile && pnpm build` | same |
| Deploy command | `npx wrangler deploy` | `npx wrangler deploy` |
| Build variable | — | `CLOUDFLARE_ENV=preview` |
| GitHub App | production App | preview App |

Turn off "Builds for non-production branches" on both Workers (Cloudflare turns it on by default). If it stays on, the production Worker uploads a preview version for every other branch. That version is built without `CLOUDFLARE_ENV`, runs with the production App and secrets, and its callback URL isn't registered, so sign-in fails. To test a branch, point `githubkins-preview` at it.

`pnpm build` runs `tsc -b && vite build`, so a type error fails the Workers Build too; `@cloudflare/vite-plugin` writes the deployable Worker config to `dist/`, and plain `wrangler deploy` picks it up. The environment is chosen at build time by `CLOUDFLARE_ENV` (it selects `env.preview` in `wrangler.jsonc`), so don't pass `--env` to `wrangler deploy`.

For a manual deployment, run `pnpm run deploy` (or `CLOUDFLARE_ENV=preview pnpm run deploy` for preview). This builds before invoking Wrangler. Each build regenerates `/sitemap.xml` from the client HTML entries and writes its production URL to `/robots.txt`. Use `pnpm run deploy --dry-run` to check the package without publishing.

Preview uses a separate Worker with a fixed URL because a GitHub App only accepts exact callback URLs: register `https://githubkins-preview.<your-subdomain>.workers.dev/auth/callback` in the preview App. Per-branch preview URLs work only if you add each one as a callback URL too.

Per Worker, under Settings → Variables and Secrets:

- Secrets: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_KEY` (`openssl rand -base64 32`, a different key per Worker).
- For [Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/), generate a separate Ed25519 key per Worker. Run `openssl genpkey -algorithm Ed25519 -outform DER | openssl base64 -A | pnpm exec wrangler secret put WEB_BOT_AUTH_KEY --name gha-tomator` once for production. Changing this secret rotates the public key.
- Plain var `GITHUB_APP_SLUG` lives in `wrangler.jsonc` (`vars` and `env.preview.vars`). Replace the placeholder slugs with your Apps' slugs; values set only in the dashboard are overwritten on the next deploy.

## Secrets

- The repository stores no tokens. `.dev.vars` is gitignored.
- A user's GitHub access token lives only in their own encrypted `HttpOnly` cookie, for at most 8 hours. It is never sent to the browser's JS, stored or logged. No refresh token is kept for the browser. Agents connect over MCP at `/mcp` (OAuth with dynamic client registration); their token and GitHub refresh token live only inside the encrypted tokens the agent holds, so the agent refreshes without signing in again.
- The App client secret exchanges the sign-in code for a token. `SESSION_KEY` encrypts the cookie. Store secrets in Cloudflare or in `.dev.vars` locally.
- `WEB_BOT_AUTH_KEY` (base64 PKCS#8) signs the public JWKS at `/.well-known/http-message-signatures-directory` and outgoing GitHub Marketplace searches on HTTPS deployments. Without it the directory returns 503 and searches run unsigned. GitHub API calls, OAuth exchanges and downloads never use this key.
- No personal access token, installation token or App private key is used anywhere.
