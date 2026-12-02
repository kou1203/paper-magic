import { expect, test, type Locator, type Page } from "@playwright/test";
import { formatJPY } from "@/lib/format";
import { E2E_FILE_PREFIX, STALE_AFTER_MS, expensesBetween, newRunPrefix, removeUploads, sampleCsv } from "../support/test-data";
import { SKIP_REASON, testUser } from "../support/test-user";

test.skip(!testUser(), SKIP_REASON);

// The sample statements are 2024; they are imported here as 2022 (and June again as 2021),
// so this suite meets no date used by the other suites and can run beside them.
const YEAR = 2022;
const PREVIOUS_YEAR = 2021;
const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const prefix = newRunPrefix();
const SLOW = { timeout: 90_000 };

const statements = MONTHS.map((mm) => ({ mm, name: `${prefix}${YEAR}-${mm}-expense.csv`, ...sampleCsv(`2024-${mm}`, YEAR) }));
const previousJune = { name: `${prefix}${PREVIOUS_YEAR}-06-expense.csv`, ...sampleCsv("2024-06", PREVIOUS_YEAR) };
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const monthTotal = (mm: string) => statements[Number(mm) - 1].total;
const yearTotal = sum(statements.map((s) => s.total));
const firstHalf = sum(statements.slice(0, 6).map((s) => s.total));
const secondHalf = sum(statements.slice(6).map((s) => s.total));

/** `40件` but not `140件`; yen amounts likewise. */
const exactly = (text: string) => new RegExp(`(?<![\\d,])${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d,])`);

/** The yen amount in a cell such as `¥1,280`, `＋¥14,000(＋29.2%)` or `−¥5,780(−21.5%)`. */
function yen(text: string): number {
  const match = /([＋+−-])?¥([\d,]+)/.exec(text);
  if (!match) throw new Error(`金額を読み取れません: ${text}`);
  const value = Number(match[2].replace(/,/g, ""));
  return match[1] === "−" || match[1] === "-" ? -value : value;
}

async function cellTexts(rows: Locator, column: number): Promise<string[]> {
  return rows.evaluateAll((els, col) => els.map((row) => row.querySelectorAll("th, td")[col]?.textContent ?? ""), column);
}

async function drop(page: Page, files: { name: string; buffer: Buffer }[]) {
  await page.goto("/upload");
  const input = page.getByRole("group", { name: "CSVファイル" }).locator('input[type="file"]');
  // Files set before React has attached to the page are ignored. React marks the elements it has
  // hydrated with a `__react…` property, so wait for that instead of guessing (and never retry:
  // a second drop could upload everything twice).
  await page.waitForFunction(() => {
    const el = document.querySelector('input[type="file"]');
    return el !== null && Object.keys(el).some((key) => key.startsWith("__react"));
  });
  await input.setInputFiles(files.map((f) => ({ name: f.name, mimeType: "text/csv", buffer: f.buffer })));
  for (const file of files) {
    await expect(page.getByRole("listitem").filter({ hasText: file.name }).getByText("受け付けました")).toBeVisible(SLOW);
  }
}

function section(page: Page, heading: string): Locator {
  return page.locator("section").filter({ has: page.getByRole("heading", { name: heading }) });
}

test.describe.configure({ mode: "serial" });

test.describe("レポート画面", () => {
  test.beforeAll(async () => {
    await removeUploads(E2E_FILE_PREFIX, STALE_AFTER_MS);
    for (const year of [YEAR, PREVIOUS_YEAR]) {
      const existing = await expensesBetween(`${year}-01-01`, `${year + 1}-01-01`);
      expect(existing.count, `テスト用アカウントに${year}年の経費が既にあります（別の実行が同じアカウントを使っているか、手動で取り込んだデータがあります）`).toBe(0);
    }
  });

  test.afterAll(async () => {
    await removeUploads(prefix).catch((error: unknown) => console.error("E2E のデータを片付けられませんでした:", error));
  });

  test("サンプルCSV 12ヶ月分（と前年の6月）を取り込む", async ({ page }) => {
    test.setTimeout(240_000);
    await drop(page, statements);
    await expect
      .poll(() => expensesBetween(`${YEAR}-01-01`, `${YEAR + 1}-01-01`), SLOW)
      .toEqual({ count: sum(statements.map((s) => s.rows)), total: yearTotal });
    await drop(page, [previousJune]);
    await expect
      .poll(() => expensesBetween(`${PREVIOUS_YEAR}-01-01`, `${PREVIOUS_YEAR + 1}-01-01`), SLOW)
      .toEqual({ count: previousJune.rows, total: previousJune.total });
  });

  test("通年の合計・構成比・勘定科目別合計が CSV 12ヶ月分と一致する", async ({ page }) => {
    await page.goto(`/reports?period=${YEAR}`);
    await expect(page.getByRole("heading", { level: 1, name: "レポート" })).toBeVisible(SLOW);
    await expect(page.getByRole("combobox", { name: "期間" })).toHaveValue(String(YEAR));

    // The total sits in the middle of the ring (an aria-hidden element), not just anywhere in the card.
    await expect(section(page, "カテゴリ構成比").locator("[aria-hidden]").filter({ hasText: "合計" })).toContainText(
      exactly(formatJPY(yearTotal)),
    );

    const totals = section(page, "勘定科目別 合計");
    const rows = totals.locator("tbody tr");
    await expect(rows.first()).toBeVisible(SLOW);
    // The category rows add up to the total shown below them, which is the CSV total.
    await expect.poll(async () => sum((await cellTexts(rows, 1)).map(yen))).toBe(yearTotal);
    await expect(totals.locator("tfoot td")).toHaveText(formatJPY(yearTotal));
  });

  test("上半期と下半期の合計が CSV と一致し、足すと通年になる", async ({ page }) => {
    await page.goto(`/reports?period=${YEAR}-H1`);
    await expect(section(page, "勘定科目別 合計").locator("tfoot td")).toHaveText(formatJPY(firstHalf));
    await page.goto(`/reports?period=${YEAR}-H2`);
    await expect(section(page, "勘定科目別 合計").locator("tfoot td")).toHaveText(formatJPY(secondHalf));
    expect(firstHalf + secondHalf).toBe(yearTotal);
  });

  test("期間をフォームで切り替えられる", async ({ page }) => {
    await page.goto(`/reports?period=${YEAR}`);
    await page.getByRole("combobox", { name: "期間" }).selectOption(`${YEAR}-H1`);
    await page.getByRole("button", { name: "表示" }).click();
    await expect(page).toHaveURL(new RegExp(`period=${YEAR}-H1`));
    await expect(section(page, "勘定科目別 合計").locator("tfoot td")).toHaveText(formatJPY(firstHalf));
  });

  test("前月比の表が 11月 → 12月の合計と増減額に一致する", async ({ page }) => {
    await page.goto(`/reports?period=${YEAR}`);
    const table = section(page, "カテゴリ別 前月比");
    const rows = table.locator("tbody tr");
    await expect(rows.first()).toBeVisible(SLOW);

    const column = (index: number) => async () => sum((await cellTexts(rows, index)).map(yen));
    await expect.poll(column(1)).toBe(monthTotal("11"));
    await expect.poll(column(2)).toBe(monthTotal("12"));
    await expect.poll(column(3)).toBe(monthTotal("12") - monthTotal("11"));
  });

  test("前年同月比較に前年の6月が出て、データの無い月は「データなし」になる", async ({ page }) => {
    await page.goto(`/reports?period=${YEAR}`);
    const table = page.getByRole("table", { name: /前年同月比較/ });
    await expect(table.getByRole("columnheader")).toHaveText(["月", `${PREVIOUS_YEAR}年`, `${YEAR}年`]);

    const june = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "6月" }) });
    await expect(june).toContainText(exactly(formatJPY(previousJune.total)));
    await expect(june).toContainText(exactly(formatJPY(monthTotal("06"))));
    const may = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "5月" }) });
    await expect(may).toContainText("データなし");
    await expect(may).toContainText(exactly(formatJPY(monthTotal("05"))));
  });

  test("印刷では、サイドバーと操作ボタンが隠れ、印刷用の見出しが現れる", async ({ page }) => {
    await page.goto(`/reports?period=${YEAR}`);
    const picker = page.getByRole("combobox", { name: "期間" });
    await expect(picker).toBeVisible(SLOW);
    await expect(page.getByRole("button", { name: "PDF出力" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "メインメニュー" })).toBeVisible();

    // On screen the heading is visually hidden (a 1px box); in print it takes its place on the page.
    const title = page.getByRole("heading", { name: `${YEAR}年通年 経費レポート` });
    expect((await title.boundingBox())?.width).toBeLessThanOrEqual(1);

    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("navigation", { name: "メインメニュー" })).toBeHidden();
    await expect(page.getByRole("button", { name: "PDF出力" })).toBeHidden();
    await expect(picker).toBeHidden();
    await expect.poll(async () => (await title.boundingBox())?.width ?? 0).toBeGreaterThan(100);
    await expect(section(page, "勘定科目別 合計")).toBeVisible();
  });
});
