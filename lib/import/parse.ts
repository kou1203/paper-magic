import ExcelJS from "exceljs";
import Papa from "papaparse";
import { assertXlsxSignature, decodeCsv } from "./decode";
import { MAX_STATEMENT_ROWS, readStatement, StatementFormatError, type ParsedStatement, type RawTable } from "./table";
import { assertZipInflatesWithin } from "./zip";

/**
 * A statement sheet is small; refuse archives that would inflate beyond this.
 * exceljs turns every cell into objects before we can count rows: ~20 MB of
 * sheet XML measured ~360 MB of heap. A 5,000-row statement inflates to well
 * under 2 MB, so 6 MB leaves room for styles and long descriptions.
 */
export const MAX_XLSX_UNCOMPRESSED_BYTES = 6 * 1024 * 1024;
/** Columns read per row; statements have a handful, a far-away stray cell must not widen every row. */
export const MAX_XLSX_COLUMNS = 50;
/** Rows above the header (titles, account info) plus a little slack. */
const MAX_XLSX_ROWS = MAX_STATEMENT_ROWS + 100;

/** Options for reading a statement file. */
export type ParseOptions = { fileName?: string };

/**
 * CSV bytes → statement rows. Line numbers in messages are physical lines of
 * the file: a quoted cell that spans several lines pushes the later rows down
 * by that many lines, as it does in a text editor.
 */
export function parseCsvStatement(bytes: Uint8Array, options: ParseOptions = {}): ParsedStatement & { encoding: string } {
  const { text, encoding } = decodeCsv(bytes);
  const rows: string[][] = [];
  const lineNumbers: number[] = [];
  const errors: Papa.ParseError[] = [];
  let start = 0; // where the current row begins in `text`
  let line = 1; // physical line of `start`
  Papa.parse<string[]>(text, {
    skipEmptyLines: false,
    step: (result) => {
      rows.push(result.data.map((cell) => cell ?? ""));
      lineNumbers.push(line);
      // Papa's own row number is 0 inside step(); report the physical line instead.
      errors.push(...result.errors.map((e) => ({ ...e, row: line - 1 })));
      // meta.cursor is the offset just after this row (and its line break).
      const end = result.meta.cursor;
      line += (text.slice(start, end).match(/\r\n|\r|\n/g) ?? []).length;
      start = end;
    },
  });
  // Papa reports ragged rows as errors but still returns them; only give up on real quoting errors.
  const fatal = errors.find((e) => e.type === "Quotes");
  if (fatal) {
    throw new StatementFormatError(`CSVの${(fatal.row ?? 0) + 1}行目を読み取れませんでした（引用符の対応が取れていません）。`);
  }
  return { ...readStatement(rows, { lineNumbers, fileName: options.fileName }), encoding };
}

/** One spreadsheet cell as text: dates as YYYY-MM-DD, formulas as their cached result. */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    // exceljs gives dates at UTC midnight for date-only cells.
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "number") return String(value);
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("richText" in value) return value.richText.map((part) => part.text).join("");
    if ("text" in value) return String(value.text);
  }
  return "";
}

/** xlsx bytes → statement rows from the first worksheet. */
export async function parseXlsxStatement(bytes: Uint8Array, options: ParseOptions = {}): Promise<ParsedStatement> {
  assertXlsxSignature(bytes);
  // Really inflate (with a hard cap) before exceljs expands it in memory.
  assertZipInflatesWithin(bytes, MAX_XLSX_UNCOMPRESSED_BYTES);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  } catch {
    throw new StatementFormatError("Excel（.xlsx）ファイルを開けませんでした。");
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new StatementFormatError("Excelファイルにシートがありません。");

  // rowCount is the last used row number (cheap). A stray cell far down the
  // sheet would otherwise make us walk a million rows.
  if (sheet.rowCount > MAX_XLSX_ROWS) {
    throw new StatementFormatError(
      `1つのファイルで取り込めるのは${MAX_STATEMENT_ROWS.toLocaleString("ja-JP")}行までです（シートの${sheet.rowCount.toLocaleString("ja-JP")}行目に値があります）。`,
    );
  }

  const table: RawTable = [];
  // Only rows that hold data; each read once, capped at MAX_XLSX_COLUMNS.
  sheet.eachRow((row, rowNumber) => {
    const values = row.values as ExcelJS.CellValue[];
    const width = Math.min(values.length - 1, MAX_XLSX_COLUMNS);
    const cells: string[] = [];
    for (let col = 1; col <= width; col++) cells.push(cellText(values[col]));
    table[rowNumber - 1] = cells;
  });
  // Fill skipped (empty) rows so line numbers match the sheet.
  for (let i = 0; i < table.length; i++) table[i] ??= [];
  return readStatement(table, { fileName: options.fileName });
}
