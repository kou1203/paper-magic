import { expect, test as setup } from "@playwright/test";
import { AUTH_STATE_PATH, SKIP_REASON, testUser } from "./support/test-user";

setup("テスト用アカウントでログインしてセッションを保存する", async ({ page }) => {
  const user = testUser();
  setup.skip(!user, SKIP_REASON);

  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill(user!.email);
  await page.getByLabel("パスワード").fill(user!.password);
  await page.locator("form").getByRole("button").click();

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { level: 1, name: "ダッシュボード" })).toBeVisible();

  await page.context().storageState({ path: AUTH_STATE_PATH });
});
