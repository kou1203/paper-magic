import { expect, test, type Page } from "@playwright/test";
import { formatJPY } from "@/lib/format";
import {
  STALE_AFTER_MS,
  E2E_FILE_PREFIX,
  expensesInMonth,
  newRunPrefix,
  removeUploads,
  sampleCsv,
} from "../support/test-data";
import { SKIP_REASON, testUser } from "../support/test-user";

test.skip(!testUser(), SKIP_REASON);

const MONTH = "2024-06";
const sample = sampleCsv(MONTH);
const prefix = newRunPrefix();
const fileName = `${prefix}${MONTH}-expense.csv`;
const againName = `${prefix}${MONTH}-expense-again.csv`;
/** Importing takes a moment on a cold `next dev`. */
const SLOW = { timeout: 30_000 };

/** `40件` but not `140件`. */
const exactly = (text: string) => new RegExp(`(?<![\\d,])${text}(?!\\d)`);

// One import, checked from every screen that shows it, so these run in order.
// The account's expenses are deduplicated per user, so only one run at a time can
// import this month: use a separate test account for each worktree running E2E.
test.describe.configure({ mode: "serial" });

test.describe("サンプルCSVの取り込み（2024年6月）", () => {
  test.beforeAll(async () => {
    // Leftovers of an interrupted run, but not the data of a run that is still going.
    await removeUploads(E2E_FILE_PREFIX, STALE_AFTER_MS);
    const before = await expensesInMonth(MONTH);
    expect(
      before.count,
      `テスト用アカウントに${MONTH}の経費が既にあります（別の実行が同じアカウントを使っているか、手動で取り込んだデータがあります）`,
    ).toBe(0);
  });

  test.afterAll(async () => {
    // Do not let a cleanup problem hide the results; the next run removes what is left.
    await removeUploads(prefix).catch((error: unknown) => console.error("E2E のデータを片付けられませんでした:", error));
  });

  async function upload(page: Page, name: string) {
    await page.goto("/upload");
    await page
      .getByRole("group", { name: "CSVファイル" })
      .locator('input[type="file"]')
      .setInputFiles({ name, mimeType: "text/csv", buffer: sample.buffer });
    await expect(page.getByRole("listitem").filter({ hasText: name }).getByText("受け付けました")).toBeVisible(SLOW);
  }

  test("アップロードすると履歴が取込完了になり、全行が取り込まれる", async ({ page }) => {
    await upload(page, fileName);

    const row = page.getByRole("row").filter({ hasText: fileName });
    await expect(row.getByText("取込完了")).toBeVisible(SLOW);
    await expect(row.getByText(`${sample.rows}件`, { exact: true })).toBeVisible();
    await expect(row.getByText(/スキップ/)).toHaveCount(0);
    expect(await expensesInMonth(MONTH)).toEqual({ count: sample.rows, total: sample.total });
  });

  test("経費明細の件数と合計が CSV と一致する", async ({ page }) => {
    await page.goto(`/expenses?month=${MONTH}`);
    const summary = page.getByText(/件 ・ 合計/);
    await expect(summary).toContainText(exactly(`${sample.rows}件`));
    await expect(summary).toContainText(exactly(formatJPY(sample.total)));
  });

  test("ダッシュボードの月合計が CSV と一致する", async ({ page }) => {
    await page.goto(`/dashboard?month=${MONTH}`);
    const kpi = page.getByRole("region", { name: /の経費合計/ });
    await expect(kpi).toContainText(exactly(formatJPY(sample.total)));
  });

  test("同じ内容を別名で再アップロードしても増えない", async ({ page }) => {
    await upload(page, againName);

    const row = page.getByRole("row").filter({ hasText: againName });
    await expect(row.getByText("取込完了")).toBeVisible(SLOW);
    await expect(row.getByText("0件", { exact: true })).toBeVisible();
    await expect(row.getByText(`スキップ ${sample.rows}件`)).toBeVisible();
    expect(await expensesInMonth(MONTH)).toEqual({ count: sample.rows, total: sample.total });
  });
});
