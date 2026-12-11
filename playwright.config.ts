import { defineConfig, devices } from "@playwright/test";

// BASE_URL points the suite at a deployed Worker (CI: the preview URL); without it, a local production build is served.
const baseURL = process.env.BASE_URL || "http://localhost:4173";

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL, trace: "on-first-retry" },
  testMatch: /.*\.spec\.ts/,
  projects: [
    // No traces where they would hold a password, TOTP or session cookie: CI uploads test-results on failure.
    { name: "setup", testMatch: /auth\.setup\.ts/, use: { trace: "off" } },
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: /acceptance\.spec\.ts/ },
    // Signed-in scenarios against the test org (e2e/README.md); skipped while its secrets are unset.
    { name: "acceptance", testMatch: /acceptance\.spec\.ts/, use: { ...devices["Desktop Chrome"], trace: "off", screenshot: "only-on-failure" }, dependencies: ["setup"] },
  ],
  // CI builds in the step before, so only serve there.
  webServer: process.env.BASE_URL ? undefined : { command: `${process.env.CI ? "" : "pnpm build && "}pnpm preview --port 4173 --strictPort`, url: baseURL, reuseExistingServer: !process.env.CI, timeout: 180_000 },
});
