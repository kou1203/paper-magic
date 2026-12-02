import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { clearLoginThrottle, throttleSecret } from "../support/test-data";
import { testUser } from "../support/test-user";

const user = testUser();
test.skip(!user || !throttleSecret(), "テスト用アカウントと LOGIN_THROTTLE_SECRET が未設定のため、ログイン制限のテストをスキップします");

/** Five failed attempts are allowed; the sixth is refused (see the login_throttle migration). */
const ALLOWED_ATTEMPTS = 5;
const WRONG = "wrong-password-123";
const WRONG_MESSAGE = "メールアドレスまたはパスワードが正しくありません";

// A fake address that exists nowhere, so locking it touches no real account.
const strangerEmail = `e2e-throttle-${randomUUID().slice(0, 8)}@paper-magic.test`;

/** Opens the login screen once React has taken it over (a submit before that is not handled by the app). */
async function openLogin(page: Page) {
  await page.goto("/login");
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((key) => key.startsWith("__react"));
  });
}

/** Signs in through the form and waits until the server has answered. */
async function submit(page: Page, email: string, password: string) {
  await page.getByLabel("メールアドレス").fill(email);
  await page.getByLabel("パスワード").fill(password);
  await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/login"),
    page.locator("form").getByRole("button").click(),
  ]);
}

test.describe("ログイン試行の制限", () => {
  // The counters live in the shared database; give them back whatever happens.
  test.afterAll(async () => {
    for (const email of [strangerEmail, user!.email]) {
      await clearLoginThrottle(email).catch((error: unknown) => console.error("ログイン試行の回数を戻せませんでした:", error));
    }
  });

  test("同じメールアドレスで続けて失敗すると、6回目から試行できなくなり、他のユーザーには影響しない", async ({ page }) => {
    await openLogin(page);
    for (let attempt = 1; attempt <= ALLOWED_ATTEMPTS; attempt++) {
      await submit(page, strangerEmail, WRONG);
      await expect(page.getByText(WRONG_MESSAGE), `${attempt}回目`).toBeVisible();
      await expect(page.getByText(/一時的に試行できません/)).toHaveCount(0);
    }

    await submit(page, strangerEmail, WRONG);
    await expect(page.getByText(/このメールアドレスでは一時的に試行できません。約\d+分後にもう一度お試しください/)).toBeVisible();
    await expect(page.getByText(WRONG_MESSAGE)).toHaveCount(0);
    // The address was kept for another try.
    await expect(page.getByLabel("メールアドレス")).toHaveValue(strangerEmail);

    // Someone else signs in as usual while that address is locked.
    await submit(page, user!.email, user!.password);
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("ログインに成功すると失敗の回数が戻る", async ({ page }) => {
    // Without the reset, the sixth attempt below (3 failures + 1 success + 2) would already be refused.
    await openLogin(page);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await submit(page, user!.email, WRONG);
      await expect(page.getByText(WRONG_MESSAGE), `${attempt}回目`).toBeVisible();
    }
    await submit(page, user!.email, user!.password);
    await expect(page).toHaveURL(/\/dashboard/);

    // A signed-in browser is sent away from /login, so use a fresh one.
    const other = await page.context().browser()!.newContext();
    try {
      const again = await other.newPage();
      await openLogin(again);
      for (let attempt = 1; attempt <= 3; attempt++) {
        await submit(again, user!.email, WRONG);
        await expect(again.getByText(WRONG_MESSAGE), `やり直し${attempt}回目`).toBeVisible();
      }
      await expect(again.getByText(/一時的に試行できません/)).toHaveCount(0);
    } finally {
      await other.close();
    }
  });
});
