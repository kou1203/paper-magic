import { expect, test } from "@playwright/test";
import { formatJPY } from "@/lib/format";
import { removeE2eUploads, sampleCsv, uniqueFileName } from "../support/test-data";
import { SKIP_REASON, testUser } from "../support/test-user";

test.skip(!testUser(), SKIP_REASON);

const MONTH = "2024-06";
const sample = sampleCsv(MONTH);

// One import, checked from every screen that shows it, so these run in order.
test.describe.configure({ mode: "serial" });

test.describe("サンプルCSVの取り込み（2024年6月）", () => {
  const fileName = uniqueFileName(`${MONTH}-expense.csv`);
  const againName = uniqueFileName(`${MONTH}-expense-again.csv`);

  // A run that was interrupted may have left its data behind; remove it before and after.
  test.beforeAll(removeE2eUploads);
  test.afterAll(removeE2eUploads);

  async function upload(page: import("@playwright/test").Page, name: string) {
    await page.goto("/upload");
    await page
      .getByRole("group", { name: "CSVファイル" })
      .locator('input[type="file"]')
      .setInputFiles({ name, mimeType: "text/csv", buffer: sample.buffer });
    await expect(page.getByRole("listitem").filter({ hasText: name }).getByText("受け付けました")).toBeVisible();
  }

  test("アップロードすると履歴が取込完了になり、全行が取り込まれる", async ({ page }) => {
    await upload(page, fileName);

    const row = page.getByRole("row").filter({ hasText: fileName });
    await expect(row.getByText("取込完了")).toBeVisible();
    await expect(row.getByText(`${sample.rows}件`, { exact: true })).toBeVisible();
    await expect(row.getByText(/スキップ/)).toHaveCount(0);
  });

  test("経費明細の件数と合計が CSV と一致する", async ({ page }) => {
    await page.goto(`/expenses?month=${MONTH}`);
    const summary = page.getByText(/件 ・ 合計/);
    await expect(summary).toContainText(`${sample.rows}件`);
    await expect(summary).toContainText(formatJPY(sample.total));
  });

  test("ダッシュボードの月合計が CSV と一致する", async ({ page }) => {
    await page.goto(`/dashboard?month=${MONTH}`);
    const kpi = page.getByRole("region", { name: /の経費合計/ });
    await expect(kpi).toContainText(formatJPY(sample.total));
  });

  test("同じ内容を別名で再アップロードしても増えない", async ({ page }) => {
    await upload(page, againName);

    const row = page.getByRole("row").filter({ hasText: againName });
    await expect(row.getByText("取込完了")).toBeVisible();
    await expect(row.getByText(`スキップ ${sample.rows}件`)).toBeVisible();

    await page.goto(`/expenses?month=${MONTH}`);
    await expect(page.getByText(/件 ・ 合計/)).toContainText(`${sample.rows}件`);
  });
});
