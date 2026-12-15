import { expect, test } from "@playwright/test";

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
