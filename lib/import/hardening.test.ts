import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { decodeCsv } from "./decode";
import { MAX_XLSX_COLUMNS, parseXlsxStatement } from "./parse";
import { StatementFormatError, normaliseCategory, readStatement, truncate } from "./table";
import { zipUncompressedSize } from "./zip";

async function xlsx(build: (sheet: ExcelJS.Worksheet) => void): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  build(wb.addWorksheet("明細"));
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("xlsx limits", () => {
  it("rejects a sheet with a stray cell far below, without walking every row", async () => {
    const file = await xlsx((sheet) => {
      sheet.addRow(["日付", "摘要", "金額"]);
      sheet.addRow(["2024-06-01", "A", 100]);
      sheet.getCell("A1048576").value = "x";
    });
    const started = Date.now();
    await expect(parseXlsxStatement(file)).rejects.toThrow(/5,000行まで/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("caps the columns read per row when a stray cell sits far to the right", async () => {
    const file = await xlsx((sheet) => {
      sheet.addRow(["日付", "摘要", "金額"]);
      sheet.addRow(["2024-06-01", "A", 100]);
      sheet.getCell("XFD1").value = "x";
    });
    const parsed = await parseXlsxStatement(file);
    expect(parsed.rows).toHaveLength(1);
    expect(MAX_XLSX_COLUMNS).toBeLessThan(16384);
  });

  it("reads the uncompressed size from the ZIP directory", async () => {
    const file = await xlsx((sheet) => sheet.addRow(["日付", "摘要", "金額"]));
    expect(zipUncompressedSize(file)).toBeGreaterThan(file.byteLength);
  });

  it("refuses a truncated archive", async () => {
    const file = await xlsx((sheet) => sheet.addRow(["日付", "摘要", "金額"]));
    expect(() => zipUncompressedSize(file.subarray(0, file.byteLength - 30))).toThrow(StatementFormatError);
  });
});

describe("value limits", () => {
  it("rejects amounts above the form's limit instead of failing the whole import", () => {
    const parsed = readStatement([
      ["date", "description", "amount"],
      ["2024-06-01", "OK", "1,000,000,000"],
      ["2024-06-02", "typo", "3,000,000,000"],
      ["2024-06-03", "refund typo", "-3000000000"],
    ]);
    expect(parsed.rows.map((r) => r.amountJpy)).toEqual([1_000_000_000]);
    expect(parsed.errors).toEqual([
      { line: 3, reason: "金額が大きすぎます" },
      { line: 4, reason: "金額が大きすぎます" },
    ]);
  });

  it("truncates by character, never splitting an emoji", () => {
    const value = `${"a".repeat(499)}😀tail`;
    const cut = truncate(value, 500);
    expect(Array.from(cut)).toHaveLength(500);
    expect(cut.endsWith("😀")).toBe(true);
    expect(truncate("short", 500)).toBe("short");
  });

  it("normalises category names so full-width variants match the mapping", () => {
    expect(normaliseCategory(" ＳａａＳ/ソフトウェア ")).toBe("SaaS/ソフトウェア");
    const parsed = readStatement([
      ["date", "description", "amount", "category"],
      ["2024-06-01", "A", "100", "ＳａａＳ/ソフトウェア"],
    ]);
    expect(parsed.rows[0].sourceCategory).toBe("SaaS/ソフトウェア");
  });

  it("explains UTF-16 files instead of calling them binary", () => {
    expect(() => decodeCsv(new Uint8Array([0xff, 0xfe, 0x65, 0x00]))).toThrow(/UTF-16/);
  });
});
