import { expect, test } from "@playwright/test";

test.describe("未ログイン時のアクセス制御", () => {
  test("トップページはログイン画面へリダイレクトされる", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login(\?|$)/);
    await expect(page.getByRole("heading", { level: 1, name: "Paper Magic" })).toBeVisible();
  });

  test("保護されたページは next 付きでログイン画面へリダイレクトされる", async ({ page }) => {
    await page.goto("/expenses?month=2024-03");
    const url = new URL(page.url());
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe("/expenses?month=2024-03");
  });

  test("エクスポート API はリダイレクトせず 401 を返す", async ({ request }) => {
    const response = await request.get("/expenses/export", { maxRedirects: 0 });
    expect(response.status()).toBe(401);
    expect(await response.text()).toContain("ログインが必要です");
  });
});
