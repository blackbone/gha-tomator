import { expect, test } from "@playwright/test";

test("robots.txt points to the public XML sitemap", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(robots.headers()["content-type"]).toMatch(/^text\/plain/);
  expect((await robots.text()).split(/\r?\n/)).toContain("Sitemap: https://gha-tomator.uprt.dev/sitemap.xml");

  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()["content-type"]).toMatch(/^(application|text)\/xml/);
  const xml = await sitemap.text();
  expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  expect(xml.match(/<loc>.*?<\/loc>/g)).toEqual(["<loc>https://gha-tomator.uprt.dev/</loc>"]);
});

test("homepage advertises the API catalog and MCP metadata in both formats", async ({ request }) => {
  for (const method of ["GET", "HEAD"]) {
    for (const accept of ["text/html", "text/markdown"]) {
      const home = await request.fetch("/", { method, headers: { accept } });
      expect(home.status()).toBe(200);
      const headers = home.headers();
      expect(headers["content-type"]?.split(";")[0]).toBe(accept);
      expect(headers.vary).toMatch(/\baccept\b/i);
      expect(headers.link).toContain('</.well-known/api-catalog>; rel="api-catalog"');
      expect(headers.link).toContain('</.well-known/oauth-protected-resource/mcp>; rel="describedby"; anchor="/mcp"');
      expect(headers.link).toContain('</.well-known/oauth-authorization-server>; rel="service-desc"');
    }
  }
});

test("home shows the sign-in screen", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("gha-tomator", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toHaveAttribute("href", "/auth/login?back=%2F");
});

test("deep link falls back to the SPA and keeps the path for after sign-in", async ({ page }) => {
  const res = await page.goto("/octo/repo/editor?file=ci.yml");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toHaveAttribute("href", `/auth/login?back=${encodeURIComponent("/octo/repo/editor?file=ci.yml")}`);
});

test("sign-in error screen offers a retry", async ({ page }) => {
  await page.goto("/?error=denied&back=%2Focto%2Frepo");
  await expect(page.getByRole("alert")).toContainText("Sign-in didn't complete");
  await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/auth/login?back=%2Focto%2Frepo");
});

test("API refuses without a session and is never cached", async ({ request }) => {
  const res = await request.get("/api/me");
  expect(res.status()).toBe(401);
  expect(res.headers()["cache-control"]).toBe("private, no-store");
});

test("security headers are set on the API", async ({ request }) => {
  const h = (await request.get("/api/me")).headers();
  expect(h["content-security-policy"]).toContain("default-src 'self'");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["referrer-policy"]).toBe("same-origin");
});
