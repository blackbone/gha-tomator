import { expect, test as setup } from "@playwright/test";
import { configured, notConfigured, stateOf, totp, users, type User } from "./support";

// Real sign-in through GitHub (password + TOTP, as CI has no recognised device), then the session cookie is reused per user.
for (const u of Object.keys(users) as User[]) {
  setup(`sign in as user ${u}`, async ({ page }) => {
    setup.skip(!configured, notConfigured);
    const { login, password, totp: secret } = users[u];
    if (setup.info().retry) await page.waitForTimeout(30_000 - (Date.now() % 30_000)); // GitHub refuses a TOTP code used twice
    await page.goto("/auth/login?back=%2Frepos");
    await page.locator("#login_field").fill(login!);
    await page.locator("#password").fill(password!);
    await page.locator('input[name="commit"]').click();
    await page.locator("#app_totp").fill(totp(secret!)); // GitHub submits a complete code by itself
    const authorize = page.locator('button[name="authorize"]'); // only on the first sign-in to the App
    const repos = page.getByLabel("Search repositories");
    await expect(repos.or(authorize)).toBeVisible({ timeout: 30_000 });
    if (await authorize.isVisible()) await authorize.click();
    await expect(repos).toBeVisible({ timeout: 30_000 });
    await page.context().storageState({ path: stateOf(u) });
  });
}
