import ExcelJS from "exceljs";
import Papa from "papaparse";
import { assertXlsxSignature, decodeCsv } from "./decode";
import { readStatement, StatementFormatError, type ParsedStatement, type RawTable } from "./table";

/** CSV bytes → statement rows. */
export function parseCsvStatement(bytes: Uint8Array): ParsedStatement & { encoding: string } {
  const { text, encoding } = decodeCsv(bytes);
  const result = Papa.parse<string[]>(text, { skipEmptyLines: false });
  // Papa reports ragged rows as errors but still returns them; only give up on real quoting errors.
  const fatal = result.errors.find((e) => e.type === "Quotes");
  if (fatal) {
    throw new StatementFormatError(`CSVの${(fatal.row ?? 0) + 1}行目を読み取れませんでした（引用符の対応が取れていません）。`);
  }
  return { ...readStatement(result.data.map((row) => row.map((cell) => cell ?? ""))), encoding };
}

/** One spreadsheet cell as text: dates as YYYY-MM-DD, formulas as their cached result. */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    // exceljs gives dates at UTC midnight for date-only cells.
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(value);
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("richText" in value) return value.richText.map((part) => part.text).join("");
    if ("text" in value) return String(value.text);
  }
  return "";
}

/** xlsx bytes → statement rows from the first worksheet. */
export async function parseXlsxStatement(bytes: Uint8Array): Promise<ParsedStatement> {
  assertXlsxSignature(bytes);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  } catch {
    throw new StatementFormatError("Excel（.xlsx）ファイルを開けませんでした。");
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new StatementFormatError("Excelファイルにシートがありません。");

  const table: RawTable = [];
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const cells: string[] = [];
    for (let col = 1; col <= Math.max(row.cellCount, sheet.columnCount); col++) {
      cells.push(cellText(row.getCell(col).value));
    }
    table[rowNumber - 1] = cells;
  });
  // eachRow skips trailing gaps; fill holes so line numbers match the sheet.
  for (let i = 0; i < table.length; i++) table[i] ??= [];
  return readStatement(table);
}
