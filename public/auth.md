# gha-tomator auth.md

Use this guide to give an MCP client access to GitHub Actions on behalf of a
GitHub user. The user always approves access in a browser and signs in with
GitHub. Registering a client or starting a claim alone grants no access to
repositories.

## Discover the service

Fetch [protected resource metadata](/.well-known/oauth-protected-resource/mcp)
for `/mcp` (the `resource_metadata` URL in its 401 challenge) and
[authorization server metadata](/.well-known/oauth-authorization-server)
on this origin. Check that the issuer matches the advertised authorization
server. Use the endpoints from that document.

Every method uses OAuth authorization code with S256 PKCE and the `mcp` scope;
omitting `scope` grants the same `mcp` access. GitHub App installation and user
permissions determine which repositories and operations are available. Both
methods issue the same access and refresh tokens with the same limits.

## Choose a method

- Your client can receive a browser redirect: register with a callback.
- Your client has no callback URL: use the `anonymous` identity in `agent_auth`
  and the manual claim. `anonymous` describes only the initial registration;
  access always belongs to the GitHub user who approves it.

## Register with a callback

1. POST JSON to `registration_endpoint` (`/oauth/register`). Replace the example
   callback with one you control. Keep the returned `client_id`. No client secret is needed.

   ```json
   {"client_name":"Example MCP client","redirect_uris":["https://client.example/callback"]}
   ```

2. Generate a fresh random `state` and PKCE `code_verifier`. Set `code_challenge`
   to the unpadded base64url encoding of the verifier's SHA-256 digest.
   Open `/oauth/authorize` in the user's browser with URL-encoded query parameters
   `response_type=code`, `client_id`, `redirect_uri`, `state`, `scope=mcp`,
   `code_challenge` and `code_challenge_method=S256`. Let the user decide whether to allow access.
3. Check the returned `state` and stop on a mismatch or an error. Within 60 seconds,
   POST `application/x-www-form-urlencoded` to `/oauth/token` with
   `grant_type=authorization_code`, `code`, `client_id`, the same `redirect_uri`
   and the original `code_verifier`.

## Register without a callback

### 1. Register anonymously

POST JSON to `register_uri` (`/agent/identity`, also `identity_endpoint`).
`client_name` is optional and short; the user sees it as self-reported.

```json
{"type":"anonymous","client_name":"Example MCP client"}
```

The response carries a public `registration_id` (use it as `client_id`),
`registration_type` (`anonymous`), `claim_url`, a secret `claim_token` and
`claim_token_expires` (ten minutes after registration). Keep the claim token
private: it is not a bearer credential and grants no access by itself.

### 2. Start a claim

Ask the user for their GitHub login. Generate a fresh PKCE `code_verifier` and
its S256 `code_challenge` as above. POST JSON to `claim_uri` (`/agent/identity/claim`,
also `claim_endpoint`):

```json
{"claim_token":"<claim_token>","github_login":"octocat","code_challenge":"<code_challenge>","code_challenge_method":"S256"}
```

The response carries `registration_id` and `claim_attempt` with a
`verification_uri` on this origin (`/agent/claim`) and `expires_in`, the seconds
left before the request expires. The link contains no secret you hold.

### 3. Hand off to the user

Give the user the `verification_uri` and ask them to open it only if they
started this request. The page shows your client name, the intended GitHub
login and the requested access: reading private repositories and logs,
starting workflows and publishing CI changes. The user chooses Allow or Deny,
then signs in with GitHub as that login.

After a matching sign-in, the page shows a code that lives 60 seconds. Ask the
user to copy it back to you, for example by pasting it into your chat or prompt.
No code is sent to any redirect, and nothing tells you that approval happened.

### 4. Exchange the code

Within 60 seconds, POST `application/x-www-form-urlencoded` to `/oauth/token` with
`grant_type=authorization_code`, `client_id` set to the `registration_id`, the
pasted `code` and the original `code_verifier`. Do not send `redirect_uri`:
a manual code is rejected with one.

## Differences from WorkOS user claims

This method follows [WorkOS Auth.md](https://workos.com/auth-md) anonymous
registration and user claims, with two changes:

- **GitHub login instead of email.** The claim names a GitHub login, and only
  a GitHub sign-in as that login (compared case-insensitively) can approve it.
  No email is sent or verified.
- **Manual code handoff instead of polling.** The service stores nothing, so
  there is no `user_code`, claim polling grant or `authorization_pending`.
  The user copies the authorization code to the agent, which exchanges it with PKCE.

There is no pre-claim access, identity assertion, revocation endpoint or event
endpoint. Clients that require email verification or polling cannot complete
this variant automatically.

## Use and renew access

Send MCP JSON-RPC requests to `POST /mcp` with `Authorization: Bearer <access_token>`.
Keep tokens private. If issued a `refresh_token`, renew through `/oauth/token`
with form fields `grant_type=refresh_token`, the same `client_id` and `refresh_token`.
Replace both tokens with the returned pair. A refresh token works only with the
client it was issued to. The user can revoke the app's authorization in GitHub settings.

## Errors and recovery

| Problem | What to do |
|---|---|
| The claim request is rejected (bad login, challenge or claim token) | Fix the request. If `claim_token_expires` has passed, register again. |
| The user denies, signs in as another GitHub account, or the link expires or is altered | No code is shown. Start a new claim with a fresh verifier while the claim token is valid, otherwise register again. |
| `/oauth/token` returns `invalid_grant` for a code | The code expired, was mistyped, or the verifier, client or redirect does not match. Start a new claim or authorization. |
| Renewal fails or `/mcp` returns 401 | Discard the tokens and ask the user to approve again with the method you used. |
| `/mcp` tool result has `isError: true` | GitHub refused the operation for this user; access stays valid. |
