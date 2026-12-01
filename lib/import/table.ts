import { MAX_AMOUNT_JPY, parseAmount } from "@/lib/expenses/validation";

/** A statement as rows of cell strings, before any interpretation. */
export type RawTable = string[][];

export type ColumnRole = "date" | "description" | "amount" | "category";

/**
 * Header names seen in exports from banks, card issuers and this app's own
 * sample files. Compared after `normaliseHeader`.
 */
const HEADER_ALIASES: Record<ColumnRole, readonly string[]> = {
  date: ["date", "日付", "利用日", "ご利用日", "取引日", "利用年月日", "ご利用年月日", "年月日", "お取引日", "購入日"],
  description: [
    "description",
    "摘要",
    "内容",
    "取引内容",
    "利用店名",
    "ご利用店名",
    "利用店名・商品名",
    "ご利用店名・商品名",
    "ご利用先",
    "利用先",
    "店名",
    "品名",
    "明細",
    "お取引内容",
  ],
  amount: [
    "amount",
    "amount_jpy",
    "金額",
    "利用金額",
    "ご利用金額",
    "支払金額",
    "お支払金額",
    "出金",
    "出金額",
    "お引出し",
    "支払額",
    "請求金額",
  ],
  category: ["category", "カテゴリ", "カテゴリー", "分類", "費目", "勘定科目"],
};

/** Cuts text to `max` characters without splitting an emoji (surrogate pair). */
export function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

/** Imported category names are matched after NFKC, so ＳａａＳ and SaaS are the same. */
export function normaliseCategory(value: string): string {
  return value.normalize("NFKC").trim();
}

/** Full-width → half-width, lower case, no spaces or bracketed units like "（円）". */
export function normaliseHeader(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[(（[【].*?[)）\]】]/g, "")
    .replace(/\s+/g, "");
}

export type ColumnMap = Partial<Record<ColumnRole, number>> & { date: number; description: number; amount: number };

/** Finds each role's column in a header row; null unless date, description and amount are all present. */
export function detectColumns(header: readonly string[]): ColumnMap | null {
  const normalised = header.map(normaliseHeader);
  const found: Partial<Record<ColumnRole, number>> = {};
  for (const role of Object.keys(HEADER_ALIASES) as ColumnRole[]) {
    const aliases = HEADER_ALIASES[role].map(normaliseHeader);
    const index = normalised.findIndex((h, i) => aliases.includes(h) && !Object.values(found).includes(i));
    if (index >= 0) found[role] = index;
  }
  if (found.date === undefined || found.description === undefined || found.amount === undefined) return null;
  return found as ColumnMap;
}

/** Statements put a title or account details above the header; look this far down for it. */
const HEADER_SEARCH_ROWS = 15;

export function findHeader(table: RawTable): { row: number; columns: ColumnMap } | null {
  for (let row = 0; row < Math.min(table.length, HEADER_SEARCH_ROWS); row++) {
    const columns = detectColumns(table[row]);
    if (columns) return { row, columns };
  }
  return null;
}

/**
 * Normalises a date cell to `YYYY-MM-DD`. Accepts 2024-06-01, 2024/6/1,
 * 2024.06.01, 2024年6月1日 and 20240601. Rejects impossible dates.
 */
export function normaliseDate(raw: string): string | null {
  const value = raw.normalize("NFKC").trim();
  const match =
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(value) ??
    /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(value) ??
    /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const iso = `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  if (year < 2000 || year > 2099) return null;
  return iso;
}

export type StatementRow = {
  /** 1-based line in the source (header and title rows included), for messages. */
  line: number;
  date: string;
  description: string;
  amountJpy: number;
  sourceCategory: string | null;
};

export type RowError = { line: number; reason: string };

export type ParsedStatement = { rows: StatementRow[]; errors: RowError[] };

/** Upper bound on rows taken from one file. */
export const MAX_STATEMENT_ROWS = 5000;

/** Turns a raw table into statement rows. Blank lines are skipped silently; bad lines are reported. */
export function readStatement(table: RawTable): ParsedStatement {
  const header = findHeader(table);
  if (!header) {
    throw new StatementFormatError(
      "日付・摘要・金額の列が見つかりませんでした。1行目（または表の先頭）に見出しがある明細ファイルを選んでください。",
    );
  }
  const { columns } = header;
  const rows: StatementRow[] = [];
  const errors: RowError[] = [];

  for (let i = header.row + 1; i < table.length; i++) {
    const cells = table[i];
    const line = i + 1;
    if (cells.every((cell) => cell.trim() === "")) continue;
    if (rows.length >= MAX_STATEMENT_ROWS) {
      throw new StatementFormatError(`1つのファイルで取り込めるのは${MAX_STATEMENT_ROWS.toLocaleString("ja-JP")}行までです。`);
    }

    const date = normaliseDate(cells[columns.date] ?? "");
    // Stored NFKC-normalised (half-width ｶﾅ → full-width カナ, full-width ＡＢＣ → ABC) so the
    // same shop reads and dedupes the same whichever card or bank wrote the file.
    const description = truncate((cells[columns.description] ?? "").normalize("NFKC").trim(), 500);
    const amount = parseAmount(cells[columns.amount] ?? "");
    const category = columns.category === undefined ? "" : normaliseCategory(cells[columns.category] ?? "");

    if (!date) errors.push({ line, reason: "日付を読み取れません" });
    else if (!description) errors.push({ line, reason: "摘要が空です" });
    else if (amount === null) errors.push({ line, reason: "金額を読み取れません" });
    else if (amount === 0) errors.push({ line, reason: "金額が0円です" });
    // Same limit as the manual form; also keeps values inside the integer column.
    else if (Math.abs(amount) > MAX_AMOUNT_JPY) errors.push({ line, reason: "金額が大きすぎます" });
    else rows.push({ line, date, description, amountJpy: amount, sourceCategory: category ? truncate(category, 100) : null });
  }
  return { rows, errors };
}

export class StatementFormatError extends Error {}

/**
 * Text for the dedupe key. The occurrence number keeps genuinely repeated
 * lines (same day, amount and shop) apart within one file, while importing
 * the same file again yields the same keys, so nothing is added twice.
 */
export function dedupeSource(rows: readonly StatementRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = `${row.date}|${row.amountJpy}|${row.description.toLowerCase().replace(/\s+/g, " ")}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

/** Short summary of skipped lines for the upload record, e.g. "3行目: 日付を読み取れません 他2件". */
export function summariseErrors(errors: readonly RowError[], limit = 3): string {
  const shown = errors.slice(0, limit).map((e) => `${e.line}行目: ${e.reason}`);
  const rest = errors.length - shown.length;
  return rest > 0 ? `${shown.join(" / ")} 他${rest}件` : shown.join(" / ");
}
