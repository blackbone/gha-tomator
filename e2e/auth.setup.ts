import { expect, test as setup } from "@playwright/test";
import { configured, notConfigured, stateOf, totp, users, type User } from "./support";

// Real sign-in through GitHub (password + TOTP: without 2FA GitHub asks a new device for an emailed code), then the session cookie is reused per user.
for (const u of Object.keys(users) as User[]) {
  setup(`sign in as user ${u}`, async ({ page }) => {
    setup.skip(!configured, notConfigured);
    const { login, password, totp: secret } = users[u];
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
