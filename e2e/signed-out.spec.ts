import { expect, test } from "@playwright/test";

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
