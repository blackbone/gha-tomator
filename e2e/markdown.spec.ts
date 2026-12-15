import { expect, test } from "@playwright/test";

test("the SPA serves Markdown only when requested", async ({ request }) => {
  for (const accept of ["text/markdown", "text/html;q=0.5, text/markdown", "text/markdown, */*"]) {
    const res = await request.get("/", { headers: { accept } });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toMatch(/^text\/markdown\b/);
    expect(res.headers().vary).toMatch(/\baccept\b/i);
    const body = await res.text();
    expect(body).toContain("# gha-tomator");
    expect(body).toContain("[Sign in with GitHub](/auth/login?back=%2F)");
  }
  for (const accept of ["*/*", "text/html, */*", "text/markdown;q=0", "text/markdown;q=0.5, text/html"]) {
    const res = await request.get("/", { headers: { accept } });
    expect(res.headers()["content-type"]).toMatch(/^text\/html\b/);
    expect(res.headers().vary).toMatch(/\baccept\b/i);
    expect(await res.text()).toContain('<div id="root">');
  }
});

test("an HTML validator cannot suppress a Markdown response", async ({ request }) => {
  const home = await request.get("/");
  const res = await request.get("/", { headers: { accept: "text/markdown", "if-none-match": home.headers().etag ?? "*" } });
  expect(res.status()).toBe(200);
  expect(res.headers().etag).toBeUndefined();
  expect(await res.text()).toContain("# gha-tomator");
});

test("Markdown preserves deep links and leaves non-HTML responses alone", async ({ request }) => {
  const headers = { accept: "text/markdown" };
  const page = await request.get("/octo/repo/editor?file=ci.yml", { headers });
  expect(await page.text()).toContain("/auth/login?back=%2Focto%2Frepo%2Feditor%3Ffile%3Dci.yml");
  const api = await request.get("/api/me", { headers });
  expect(api.status()).toBe(401);
  expect(api.headers()["content-type"]).toMatch(/^application\/json/);
  const sitemap = await request.get("/sitemap.xml", { headers });
  expect(sitemap.headers()["content-type"]).toMatch(/^(application|text)\/xml/);
});
