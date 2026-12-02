import { expect, test } from "@playwright/test";
import {
  STALE_AFTER_MS,
  E2E_FILE_PREFIX,
  confidenceWith,
  countPendingReceipts,
  newRunPrefix,
  readExpense,
  readUploadStatus,
  removeUploads,
  seedPendingReceipts,
} from "../support/test-data";
import { SKIP_REASON, testUser } from "../support/test-user";

test.skip(!testUser(), SKIP_REASON);

const prefix = newRunPrefix();
const runId = prefix.slice(E2E_FILE_PREFIX.length, -1);
// A month no other spec imports into, so the two can run side by side.
const DATE = "2023-03-10";
const FIRST = { vendor: `確認店A-${runId}`, amountJpy: 1280 };
const SECOND = { vendor: `確認店B-${runId}`, amountJpy: 560 };
const SLOW = { timeout: 30_000 };

let uploadId: string;
let firstId: string;
let secondId: string;

// The receipts are changed step by step (skip, fix, confirm, discard), so these run in order.
// The review queue holds every waiting receipt of the account, and shows them in upload
// time, file name, then the receipt's position in its file (index_in_file: FIRST is 0, SECOND is 1).
// So only one run at a time can use an account: use a separate test account per worktree.
test.describe.configure({ mode: "serial" });

test.describe("読み取り結果の確認画面", () => {
  test.beforeAll(async () => {
    await removeUploads(E2E_FILE_PREFIX, STALE_AFTER_MS);
    expect(
      await countPendingReceipts(),
      "テスト用アカウントに確認待ちのレシートが既にあります（別の実行が同じアカウントを使っているか、手動で試したデータがあります）",
    ).toBe(0);
    const seeded = await seedPendingReceipts(prefix, [
      {
        date: DATE,
        ...FIRST,
        confidence: confidenceWith({ total: "low", account_category: "medium" }),
        failedCheck: "明細の合計（1,200円）と小計（1,280円）が一致しません",
      },
      { date: DATE, ...SECOND, confidence: confidenceWith({}) },
    ]);
    uploadId = seeded.uploadId;
    [firstId, secondId] = seeded.expenseIds;
  });

  test.afterAll(async () => {
    await removeUploads(prefix).catch((error: unknown) => console.error("E2E のデータを片付けられませんでした:", error));
  });

  test("残り件数・読み取り結果・確度・検算の注意・原本が表示される", async ({ page }) => {
    await page.goto(`/upload/review?upload=${uploadId}`);

    await expect(page.getByRole("heading", { level: 1, name: "読み取り結果の確認" })).toBeVisible(SLOW);
    await expect(page.getByText(/残り 2 件（1 \/ 2）/)).toBeVisible();
    await expect(page.getByLabel("店舗名")).toHaveValue(FIRST.vendor);
    await expect(page.getByLabel("日付")).toHaveValue(DATE);
    await expect(page.getByLabel("金額（税込）")).toHaveValue(String(FIRST.amountJpy));

    // 金額 and 勘定科目 are uncertain; the other four fields are sure.
    await expect(page.getByText("要確認 ── 推定です")).toHaveCount(2);
    await expect(page.getByText("✓ 確度 高")).toHaveCount(4);
    await expect(page.getByRole("note")).toContainText("一致しません");

    const image = page.getByRole("img", { name: /の原本$/ });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

    // The queue lists both receipts; the first is the current one.
    const queue = page.getByRole("region", { name: "確認待ちのキュー" });
    await expect(queue.getByRole("link")).toHaveCount(2);
    await expect(queue.getByRole("link").first()).toHaveAttribute("aria-current", "true");
  });

  test("不正な入力は保存されず、エラーが表示される", async ({ page }) => {
    await page.goto(`/upload/review?expense=${firstId}`);
    await page.getByLabel("金額（税込）").fill("-100");
    await page.getByLabel("登録番号").fill("T123");
    await page.getByRole("button", { name: "この内容で確定して次へ" }).click();

    await expect(page.getByText("金額は1円以上で入力してください")).toBeVisible(SLOW);
    await expect(page.getByText(/登録番号は T と13桁/)).toBeVisible();
    // What was typed is kept, and nothing was saved.
    await expect(page.getByLabel("金額（税込）")).toHaveValue("-100");
    expect(await readExpense(firstId)).toEqual({
      status: "pending_review",
      date: DATE,
      vendor: FIRST.vendor,
      amount_jpy: FIRST.amountJpy,
      invoice_number: null,
    });
  });

  test("スキップは状態を変えずに次のレシートへ進む", async ({ page }) => {
    await page.goto(`/upload/review?expense=${firstId}`);
    await page.getByRole("link", { name: "スキップ" }).click();

    await expect(page).toHaveURL(new RegExp(`expense=${secondId}`));
    await expect(page.getByLabel("店舗名")).toHaveValue(SECOND.vendor);
    await expect(page.getByText(/残り 2 件（2 \/ 2）/)).toBeVisible();
    expect(await readUploadStatus(uploadId)).toBe("needs_review");
    expect(await readExpense(firstId)).toMatchObject({ status: "pending_review" });
    expect(await readExpense(secondId)).toMatchObject({ status: "pending_review" });
  });

  test("修正して確定すると保存され、経費明細に出て、次のレシートへ進む", async ({ page }) => {
    await page.goto(`/upload/review?expense=${secondId}`);
    const fixedVendor = `${SECOND.vendor}-修正`;
    await page.getByLabel("店舗名").fill(fixedVendor);
    await page.getByLabel("金額（税込）").fill("2,000");
    await page.getByLabel("登録番号").fill("T1234567890123");
    await page.getByRole("button", { name: "この内容で確定して次へ" }).click();

    // The other receipt is next.
    await expect(page.getByLabel("店舗名")).toHaveValue(FIRST.vendor, SLOW);
    await expect(page.getByText(/残り 1 件/)).toBeVisible();
    // One receipt is still waiting, so the upload is not complete yet.
    expect(await readUploadStatus(uploadId)).toBe("needs_review");
    expect(await readExpense(secondId)).toMatchObject({
      status: "confirmed",
      vendor: fixedVendor,
      amount_jpy: 2000,
      invoice_number: "T1234567890123",
    });

    await page.goto(`/expenses?month=2023-03&q=${encodeURIComponent(fixedVendor)}`);
    await expect(page.getByText(/1件 ・ 合計/)).toContainText("¥2,000");
    await expect(page.getByRole("row").filter({ hasText: fixedVendor })).toContainText("3/10");
  });

  test("破棄すると経費が消え、全て片付くとアップロードが取込完了になる", async ({ page }) => {
    expect(await readUploadStatus(uploadId)).toBe("needs_review");
    await page.goto(`/upload/review?expense=${firstId}`);

    await page.getByRole("button", { name: "このレシートを破棄" }).click();
    const dialog = page.getByRole("dialog", { name: "このレシートを破棄しますか？" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "破棄する" }).click();

    await expect(page.getByText("確認待ちのレシートはありません")).toBeVisible(SLOW);
    expect(await readExpense(firstId)).toBeNull();
    // Only the discarded receipt is gone; the confirmed one stays.
    expect(await readExpense(secondId)).toMatchObject({ status: "confirmed" });
    await expect.poll(() => readUploadStatus(uploadId)).toBe("completed");
  });
});
