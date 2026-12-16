import { expect, test } from "@playwright/test";

// Live discovery only: these requests read public metadata and never register, claim or sign in.
// The full manual flow with mocked GitHub (A20, E10) runs in the Worker tests.
test("agents can discover registration from the public site and MCP resources", async ({ request, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const challenge = await request.post("/mcp", { data: { jsonrpc: "2.0", id: 1, method: "initialize" } });
  expect(challenge.status()).toBe(401);
  const mcpMetadata = /resource_metadata="([^"]+)"/.exec(challenge.headers()["www-authenticate"] ?? "")?.[1];
  expect(mcpMetadata).toBe(`${origin}/.well-known/oauth-protected-resource/mcp`);

  for (const [url, id] of [["/.well-known/oauth-protected-resource", origin], [mcpMetadata!, `${origin}/mcp`]]) {
    const resource = await request.get(url!);
    expect(resource.status()).toBe(200);
    expect(resource.headers()["content-type"]).toMatch(/^application\/json\b/);
    expect(await resource.json()).toMatchObject({
      resource: id,
      authorization_servers: [origin],
      scopes_supported: ["mcp"],
      bearer_methods_supported: ["header"],
    });
  }

  const server = await request.get("/.well-known/oauth-authorization-server");
  expect(server.status()).toBe(200);
  const metadata = await server.json();
  expect(metadata.issuer).toBe(origin);
  expect(metadata.scopes_supported).toEqual(["mcp"]);
  expect(metadata.registration_endpoint).toBe(`${origin}/oauth/register`);
  // No polling grant, revocation or event endpoints: the manual claim reuses the authorization-code grant.
  expect(metadata.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  expect(metadata).not.toHaveProperty("revocation_endpoint");
  expect(metadata.agent_auth).toEqual({
    skill: `${origin}/auth.md`,
    register_uri: `${origin}/agent/identity`,
    identity_endpoint: `${origin}/agent/identity`,
    claim_uri: `${origin}/agent/identity/claim`,
    claim_endpoint: `${origin}/agent/identity/claim`,
    identity_types_supported: ["anonymous"],
    anonymous: { credential_types_supported: ["access_token", "refresh_token"] },
  });

  // A browser navigation still gets the Markdown guide, not the SPA.
  const skill = await request.get(metadata.agent_auth.skill, { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  expect(skill.status()).toBe(200);
  expect(skill.headers()["content-type"]).toMatch(/^text\/markdown\b/);
  const markdown = await skill.text();
  expect(markdown).toMatch(/^# .*auth\.md\b/im);
  const { agent_auth: auth } = metadata;
  for (const endpoint of [metadata.registration_endpoint, metadata.authorization_endpoint, metadata.token_endpoint, auth.register_uri, auth.claim_uri]) {
    expect(markdown).toContain(new URL(endpoint).pathname);
  }
  for (const doc of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/agent/claim"]) {
    expect(markdown).toContain(doc);
  }
  // The manual claim and its documented deviations from WorkOS.
  for (const text of [
    '{"type":"anonymous"',
    '"github_login"',
    '"code_challenge_method":"S256"',
    "registration_id",
    "verification_uri",
    "code_verifier",
    "grant_type=refresh_token",
    "## Differences from WorkOS user claims",
    "GitHub login instead of email",
    "Manual code handoff instead of polling",
    "## Errors and recovery",
  ]) {
    expect(markdown).toContain(text);
  }
  expect(markdown).not.toMatch(/urn:workos:agent-auth:grant-type:claim/);

  // The registration and claim endpoints accept only POST: a read is rejected, never served by the SPA.
  for (const endpoint of [auth.register_uri, auth.claim_uri]) {
    const read = await request.get(endpoint);
    expect(read.status()).toBeGreaterThanOrEqual(400);
    expect(read.status()).toBeLessThan(500);
    expect(read.headers()["content-type"] ?? "").not.toMatch(/^text\/html\b/);
  }
});
