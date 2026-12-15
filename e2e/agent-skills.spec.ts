import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { parse } from "yaml";

test("agents can discover and verify the GitHub Actions skill without signing in", async ({ request }) => {
  const root = "/.well-known/agent-skills";
  const index = await request.get(`${root}/index.json`);
  expect(index.status()).toBe(200);
  expect(index.headers()["content-type"]).toContain("application/json");
  const { $schema, skills } = await index.json();
  expect($schema).toBe("https://schemas.agentskills.io/discovery/0.2.0/schema.json");
  expect(skills).toHaveLength(1);
  const { name, description, type, url, digest } = skills[0];
  expect(name).toBe("diagnose-workflow-run");
  expect(description).toBeTruthy();
  expect(type).toBe("skill-md");
  expect(url).toBe(`${root}/${name}/SKILL.md`);

  const skill = await request.get(url);
  expect(skill.status()).toBe(200);
  expect(skill.headers()["content-type"]).toContain("text/markdown");
  const bytes = await skill.body();
  expect(digest).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  expect(parse(bytes.toString().split("---\n")[1]!)).toMatchObject({ name, description });

  for (const response of [index, skill]) {
    const head = await request.head(response.url());
    expect(head.status()).toBe(200);
    expect(head.headers()["content-type"]).toBe(response.headers()["content-type"]);
  }
  expect((await request.get(`${root}/missing/SKILL.md`)).status()).toBe(404);
});
