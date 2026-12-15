# gha-tomator auth.md

Use this guide to register an MCP client for a GitHub user. The user must
approve access in a browser and sign in with GitHub. Registering your client
alone grants no access to repositories.

## Discover the service

Fetch [protected resource metadata](/.well-known/oauth-protected-resource/mcp)
for `/mcp` (the `resource_metadata` URL in its 401 challenge) and
[authorization server metadata](/.well-known/oauth-authorization-server)
on this origin. Check that the issuer matches the advertised authorization
server. Use the endpoints from that document.

The `github` identity in `agent_auth` is specific to gha-tomator. It uses
OAuth authorization code with S256 PKCE and the `mcp` scope; omitting `scope`
grants the same `mcp` access. GitHub App installation
and user permissions determine which repositories and operations are available.

## Register and authorize

1. POST JSON to `register_uri` (`/oauth/register`). Replace the example callback
   with one you control. Keep the returned `client_id`. No client secret is needed.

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

## Use and renew access

Send MCP JSON-RPC requests to `POST /mcp` with `Authorization: Bearer <access_token>`.
Keep tokens private. If issued a `refresh_token`, renew through `/oauth/token`
with form fields `grant_type=refresh_token`, `client_id` and `refresh_token`.
Replace both tokens with the returned pair. If renewal fails, ask the user to
authorize again. The user can revoke the app's authorization in GitHub settings.
