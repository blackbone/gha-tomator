import { expect, test } from "@playwright/test";

test("agents can discover registration from the public MCP resource", async ({ request, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const resource = await request.get("/.well-known/oauth-protected-resource");
  expect(resource.status()).toBe(200);
  expect(await resource.json()).toMatchObject({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: [],
    bearer_methods_supported: ["header"],
  });

  const server = await request.get("/.well-known/oauth-authorization-server");
  expect(server.status()).toBe(200);
  const metadata = await server.json();
  expect(metadata.issuer).toBe(origin);
  expect(metadata.agent_auth).toEqual({
    skill: `${origin}/auth.md`,
    register_uri: metadata.registration_endpoint,
    identity_types_supported: ["github"],
    github: { credential_types_supported: ["access_token", "refresh_token"] },
  });

  const skill = await request.get(metadata.agent_auth.skill);
  expect(skill.status()).toBe(200);
  expect(skill.headers()["content-type"]).toMatch(/^text\/markdown\b/);
  const markdown = await skill.text();
  expect(markdown).toMatch(/^# .*auth\.md\b/im);
  for (const endpoint of [metadata.registration_endpoint, metadata.authorization_endpoint, metadata.token_endpoint]) {
    expect(markdown).toContain(new URL(endpoint).pathname);
  }
});
