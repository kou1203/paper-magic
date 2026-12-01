import { expect, test } from "@playwright/test";
import { NAV_ITEMS } from "@/lib/navigation";
import { SKIP_REASON, testUser } from "../support/test-user";

test.skip(!testUser(), SKIP_REASON);

test.describe("ログイン後の画面", () => {
  for (const item of NAV_ITEMS) {
    test(`${item.label}（${item.href}）がエラーなく表示される`, async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on("pageerror", (error) => pageErrors.push(error));

      await page.goto(item.href);

      await expect(page).toHaveURL(new RegExp(`${item.href}(\\?|$)`));
      await expect(page.getByRole("heading", { level: 1, name: item.label })).toBeVisible();
      await expect(page.getByRole("heading", { name: "エラーが発生しました" })).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "メインメニュー" }).getByRole("link", { name: item.label }))
        .toHaveAttribute("aria-current", "page");
      expect(pageErrors).toEqual([]);
    });
  }

  test("サイドバーからページを移動できる", async ({ page }) => {
    await page.goto("/dashboard");
    const nav = page.getByRole("navigation", { name: "メインメニュー" });

    for (const item of NAV_ITEMS.filter((navItem) => navItem.href !== "/dashboard")) {
      await nav.getByRole("link", { name: item.label }).click();
      await expect(page).toHaveURL(new RegExp(`${item.href}(\\?|$)`));
      await expect(page.getByRole("heading", { level: 1, name: item.label })).toBeVisible();
    }
  });

  test("ログイン済みでログイン画面を開くとダッシュボードへ戻される", async ({ page }) => {
    await page.goto("/login");
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
