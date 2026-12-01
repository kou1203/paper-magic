import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeCsv } from "./decode";
import { parseCsvStatement, parseXlsxStatement } from "./parse";
import {
  StatementFormatError,
  dedupeSource,
  detectColumns,
  normaliseDate,
  normaliseHeader,
  readStatement,
  summariseErrors,
} from "./table";

const ROOT = join(__dirname, "..", "..");
const bytes = (path: string) => new Uint8Array(readFileSync(path));

/** Independent reading of the sample files: they are simple 4-column CSVs. */
function expectedFromSample(path: string) {
  const lines = readFileSync(path, "utf8").replace(/^﻿/, "").trim().split("\n").slice(1);
  return { count: lines.length, total: lines.reduce((sum, line) => sum + Number(line.split(",")[3]), 0) };
}

describe("sample statements in src/csv", () => {
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));

  it.each(months)("2024-%s imports every row with the same count and total", (month) => {
    const path = join(ROOT, "src", "csv", `2024-${month}-expense.csv`);
    const parsed = parseCsvStatement(bytes(path));
    const expected = expectedFromSample(path);
    expect(parsed.errors).toEqual([]);
    expect(parsed.encoding).toBe("utf-8");
    expect(parsed.rows).toHaveLength(expected.count);
    expect(parsed.rows.reduce((sum, r) => sum + r.amountJpy, 0)).toBe(expected.total);
    expect(parsed.rows.every((r) => r.date.startsWith(`2024-${month}-`))).toBe(true);
    expect(parsed.rows.every((r) => r.sourceCategory)).toBe(true);
  });

  it("keeps the first column despite the UTF-8 BOM", () => {
    const parsed = parseCsvStatement(bytes(join(ROOT, "src", "csv", "2024-06-expense.csv")));
    expect(parsed.rows[0]).toEqual({
      line: 2,
      date: "2024-06-01",
      description: "スピードネット光 回線利用料",
      amountJpy: 5280,
      sourceCategory: "通信/公共料金",
    });
  });
});

describe("Shift_JIS card statement", () => {
  const parsed = parseCsvStatement(bytes(join(__dirname, "__fixtures__", "card-sjis.csv")));

  it("detects Shift_JIS and finds the header below the title lines", () => {
    expect(parsed.encoding).toBe("shift_jis");
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.map((r) => r.line)).toEqual([5, 6, 7, 8]);
  });

  it("normalises dates, full-width text and quoted amounts, keeping refunds negative", () => {
    expect(parsed.rows.map((r) => [r.date, r.description, r.amountJpy])).toEqual([
      ["2024-06-03", "AMAZON.CO.JP", 12800],
      ["2024-06-15", "スターバックス 渋谷店", 1280],
      ["2024-06-20", "JR東日本 モバイルSuica", 10000],
      ["2024-06-28", "返品 AMAZON.CO.JP", -3200],
    ]);
    expect(parsed.rows.every((r) => r.sourceCategory === null)).toBe(true);
  });
});

describe("xlsx statement", () => {
  async function workbook(build: (sheet: ExcelJS.Worksheet) => void): Promise<Uint8Array> {
    const wb = new ExcelJS.Workbook();
    build(wb.addWorksheet("明細"));
    return new Uint8Array(await wb.xlsx.writeBuffer());
  }

  it("reads the first sheet with real dates, numbers and a title row", async () => {
    const file = await workbook((sheet) => {
      sheet.addRow(["2024年6月 ご利用明細"]);
      sheet.addRow(["利用日", "利用店名", "利用金額", "カテゴリ"]);
      sheet.addRow([new Date(Date.UTC(2024, 5, 3)), "NEXUS AI Pro プラン", 4950, "SaaS/ソフトウェア"]);
      sheet.addRow(["2024/06/15", "デリバリーイーツ", "2,181", "食費/外食"]);
      sheet.addRow([]);
      sheet.addRow([new Date(Date.UTC(2024, 5, 30)), "スーパーみどり", { formula: "2700+2", result: 2702 }, "食費/外食"]);
    });
    const parsed = await parseXlsxStatement(file);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { line: 3, date: "2024-06-03", description: "NEXUS AI Pro プラン", amountJpy: 4950, sourceCategory: "SaaS/ソフトウェア" },
      { line: 4, date: "2024-06-15", description: "デリバリーイーツ", amountJpy: 2181, sourceCategory: "食費/外食" },
      { line: 6, date: "2024-06-30", description: "スーパーみどり", amountJpy: 2702, sourceCategory: "食費/外食" },
    ]);
  });

  it("rejects bytes that are not an xlsx (ZIP) file", async () => {
    await expect(parseXlsxStatement(new TextEncoder().encode("date,description\n"))).rejects.toThrow(StatementFormatError);
  });
});

describe("decodeCsv", () => {
  it("rejects binary data", () => {
    expect(() => decodeCsv(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x10]))).toThrow(StatementFormatError);
  });

  it("decodes UTF-8 without a BOM", () => {
    expect(decodeCsv(new TextEncoder().encode("日付,摘要"))).toEqual({ text: "日付,摘要", encoding: "utf-8" });
  });
});

describe("columns and values", () => {
  it("normalises headers", () => {
    expect(normaliseHeader(" ご利用金額（円） ")).toBe("ご利用金額");
    expect(normaliseHeader("Amount_JPY")).toBe("amount_jpy");
  });

  it("finds the three required columns in any order", () => {
    expect(detectColumns(["金額", "摘要", "メモ", "日付"])).toEqual({ amount: 0, description: 1, date: 3 });
    expect(detectColumns(["日付", "金額"])).toBeNull();
  });

  it.each([
    ["2024-06-01", "2024-06-01"],
    ["2024/6/1", "2024-06-01"],
    ["2024.06.01", "2024-06-01"],
    ["2024年6月1日", "2024-06-01"],
    ["20240601", "2024-06-01"],
    ["２０２４／０６／０１", "2024-06-01"],
    ["2024-06-01 10:30", "2024-06-01"],
  ])("reads the date %s", (raw, expected) => {
    expect(normaliseDate(raw)).toBe(expected);
  });

  it.each(["2024-02-30", "06/01/2024", "2024-13-01", "1999-12-31", "", "合計"])("rejects the date %j", (raw) => {
    expect(normaliseDate(raw)).toBeNull();
  });
});

describe("readStatement", () => {
  it("reports bad lines with their line number and skips blank ones", () => {
    const parsed = readStatement([
      ["date", "description", "amount"],
      ["2024-06-01", "OK", "100"],
      ["", "", ""],
      ["合計", "", "100"],
      ["2024-06-02", "", "100"],
      ["2024-06-03", "ゼロ円", "0"],
      ["2024-06-04", "金額不明", "abc"],
    ]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.errors).toEqual([
      { line: 4, reason: "日付を読み取れません" },
      { line: 5, reason: "摘要が空です" },
      { line: 6, reason: "金額が0円です" },
      { line: 7, reason: "金額を読み取れません" },
    ]);
    expect(summariseErrors(parsed.errors)).toBe(
      "4行目: 日付を読み取れません / 5行目: 摘要が空です / 6行目: 金額が0円です 他1件",
    );
  });

  it("explains a file without the required columns", () => {
    expect(() => readStatement([["foo", "bar"], ["1", "2"]])).toThrow(/日付・摘要・金額の列/);
  });
});

describe("dedupeSource", () => {
  const row = (description: string, amountJpy = 100) => ({ line: 1, date: "2024-06-15", description, amountJpy, sourceCategory: null });

  it("numbers identical lines so both are kept, and is stable across imports", () => {
    const rows = [row("デリバリーイーツ"), row("デリバリーイーツ"), row("デリバリーイーツ", 200)];
    expect(dedupeSource(rows)).toEqual([
      "2024-06-15|100|デリバリーイーツ|1",
      "2024-06-15|100|デリバリーイーツ|2",
      "2024-06-15|200|デリバリーイーツ|1",
    ]);
    expect(dedupeSource(rows)).toEqual(dedupeSource([...rows]));
  });

  it("ignores letter case and repeated spaces", () => {
    expect(dedupeSource([row("Cafe  Mori")])).toEqual(dedupeSource([row("cafe mori")]));
  });
});
