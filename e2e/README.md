# E2E

`pnpm e2e` runs two groups:

- `signed-out.spec.ts`: needs nothing.
- `acceptance.spec.ts`: scenarios E1–E8 of [docs/tech-plan.md §11](../docs/tech-plan.md), signed in as two real GitHub users in a test org. Skipped while the variables below are unset. E6 (byte-for-byte) and E7 are unit tests in `shared/yaml/workflow.test.ts`.

`auth.setup.ts` signs each user in through GitHub's login form (password + TOTP) and keeps the session in `e2e/.auth/` (gitignored). The suite writes to the test org: dispatches runs and commits `.github/workflows/e2e-stamp.yml` to `ci` of `e2e-shared`.

## Variables

| Name | CI kind | Value |
|---|---|---|
| `E2E_ORG` | variable | test org login |
| `E2E_USER_A`, `E2E_USER_B` | variable | test user logins |
| `E2E_PASSWORD_A`, `E2E_PASSWORD_B` | secret | their passwords |
| `E2E_TOTP_A`, `E2E_TOTP_B` | secret | base32 secret of their authenticator-app 2FA (the "setup key" shown when enabling 2FA) |
| `E2E_GITHUB_CLIENT_ID`, `E2E_GITHUB_CLIENT_SECRET` | secret | preview App credentials; CI uses them only when `PREVIEW_URL` is unset, to run its own build on `http://localhost:4173` |

Locally, export the same names (put the App credentials in `.dev.vars`) and run `pnpm e2e`, or `BASE_URL=<preview url> pnpm e2e`.

## Test org

1. Two dedicated GitHub users, A and B, each with authenticator-app 2FA as the preferred method (without 2FA GitHub asks CI for an emailed device code). Neither is an org owner.
2. An org with base permission "No permission", A and B as members.
3. The preview GitHub App installed on the org for all repositories. If CI runs its own build, add `http://localhost:4173/auth/callback` to the App's callback URLs.
4. Private repos, each with default branch `master` and an orphan branch `ci` as in [docs/spec.md §3–4](../docs/spec.md):

| Repo | A | B | Used by |
|---|---|---|---|
| `e2e-a` | write | — | E1 |
| `e2e-b` | — | write | E1 |
| `e2e-shared` | write | write | E3, E4, E5, E6, E8 |
| `e2e-readonly` | write | read | E2 |

`e2e-shared` and `e2e-readonly` hold these two files (replace `ORG/REPO`), with no branch rules on `ci`:

`master:.github/workflows/build.yml`

```yaml
name: build
on:
  workflow_dispatch:
    inputs:
      target: { type: choice, options: [linux, windows], default: linux, required: true }
run-name: build ${{ inputs.target }} @ ${{ github.ref_name }}
jobs:
  ci:
    uses: ORG/REPO/.github/workflows/build.yml@ci
    with: { target: "${{ inputs.target }}" }
```

`ci:.github/workflows/build.yml`

```yaml
name: build (reusable)
on:
  workflow_call:
    inputs:
      target: { type: string, required: true }
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: sleep 15
  build:
    needs: lint
    runs-on: ubuntu-latest
    steps:
      - run: echo "${{ inputs.target }}"
```
