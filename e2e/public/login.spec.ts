import { expect, test, type Page } from "@playwright/test";

const submitButton = (page: Page) => page.locator("form").getByRole("button");

test.describe("ログイン画面", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
  });

  test("フォームが表示される", async ({ page }) => {
    await expect(page).toHaveTitle(/ログイン/);
    await expect(page.getByRole("heading", { level: 1, name: "Paper Magic" })).toBeVisible();
    await expect(page.getByLabel("メールアドレス")).toBeVisible();
    await expect(page.getByLabel("パスワード")).toBeVisible();
    await expect(submitButton(page)).toHaveText("ログイン");
    await expect(page.getByRole("button", { name: "ログイン", pressed: true })).toBeVisible();
  });

  test("未入力で送信すると項目ごとのエラーが表示される", async ({ page }) => {
    await submitButton(page).click();

    const email = page.getByLabel("メールアドレス");
    await expect(page.getByText("メールアドレスを入力してください")).toBeVisible();
    await expect(page.getByText("パスワードは8文字以上で入力してください")).toBeVisible();
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toBeFocused();
  });

  test("メールアドレスの形式が不正だとエラーになり、入力値は保持される", async ({ page }) => {
    await page.getByLabel("メールアドレス").fill("not-an-email");
    await page.getByLabel("パスワード").fill("password1234");
    await submitButton(page).click();

    await expect(page.getByText("メールアドレスの形式が正しくありません")).toBeVisible();
    await expect(page.getByLabel("メールアドレス")).toHaveValue("not-an-email");
  });

  test("新規登録に切り替えるとボタンとヒントが変わる", async ({ page }) => {
    // A click before hydration does nothing (the toggle is client state), so retry until it takes.
    await expect(async () => {
      await page.getByRole("button", { name: "新規登録" }).click();
      await expect(page.getByRole("button", { name: "新規登録", pressed: true })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(submitButton(page)).toHaveText("登録する");
    await expect(page.getByText("（8文字以上）")).toBeVisible();
    await expect(page.getByLabel("パスワード")).toHaveAttribute("autocomplete", "new-password");
  });
});
