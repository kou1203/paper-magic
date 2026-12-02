import { MAX_AMOUNT_JPY, parseAmount } from "@/lib/expenses/validation";

/** A statement as rows of cell strings, before any interpretation. */
export type RawTable = string[][];

export type ColumnRole = "date" | "description" | "amount" | "category" | "deposit";

/**
 * Header names seen in exports from banks, card issuers and this app's own
 * sample files. Compared after `normaliseHeader`.
 */
const HEADER_ALIASES: Record<ColumnRole, readonly string[]> = {
  date: ["date", "日付", "利用日", "ご利用日", "取引日", "利用年月日", "ご利用年月日", "年月日", "お取引日", "購入日", "ご利用日付", "利用日付", "お支払日", "決済日"],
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
    "今回ご利用金額",
    "今回利用金額",
    "今回請求額",
    "お引落し金額",
    "引落金額",
  ],
  category: ["category", "カテゴリ", "カテゴリー", "分類", "費目", "勘定科目"],
  // Bank statements keep money in and money out in separate columns. Only
  // money out is an expense, so this column only tells deposits apart.
  deposit: ["入金", "入金額", "お預入れ", "お預入金額", "預入金額", "お預り金額", "預入"],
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

/** Aliases shorter than this only match a whole header, never the start of a longer one. */
const MIN_PREFIX_ALIAS = 3;

/**
 * Finds each role's column in a header row; null unless date, description and
 * amount are all present. A name that is exactly a known one wins. Otherwise a
 * header that merely *starts with* a known name is accepted (`ご利用金額合計`
 * for `ご利用金額`), but only for known names of three characters or more, so a
 * two-character name like 内容 does not claim every header that begins with it.
 * Prefix matches can pick the wrong column (a 合計 or 残高 column next to the
 * real one), which is why an exact match is always tried first for every role.
 */
export function detectColumns(header: readonly string[]): ColumnMap | null {
  const normalised = header.map(normaliseHeader);
  const found: Partial<Record<ColumnRole, number>> = {};
  const taken = (i: number) => Object.values(found).includes(i);
  const roles = Object.keys(HEADER_ALIASES) as ColumnRole[];
  for (const role of roles) {
    const aliases = HEADER_ALIASES[role].map(normaliseHeader);
    const index = normalised.findIndex((h, i) => aliases.includes(h) && !taken(i));
    if (index >= 0) found[role] = index;
  }
  for (const role of roles) {
    if (found[role] !== undefined) continue;
    const aliases = HEADER_ALIASES[role].map(normaliseHeader).filter((a) => a.length >= MIN_PREFIX_ALIAS);
    const index = normalised.findIndex((h, i) => !taken(i) && aliases.some((a) => h.startsWith(a)));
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

function isoOf(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2099) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return iso;
}

/** Year 1 of each Japanese era, minus one: era year n is `BASE + n` in the western calendar. */
const ERA_BASE: Record<string, number> = { 令和: 2018, r: 2018, 平成: 1988, h: 1988, 昭和: 1925, s: 1925, 大正: 1911, t: 1911 };

/** A date cell read as far as it goes: complete, or a month and day whose year must come from elsewhere. */
export type ParsedDate = { kind: "full"; iso: string } | { kind: "noYear"; month: number; day: number };

/**
 * Reads a date cell. Accepts 2024-06-01, 2024/6/1, 2024.06.01, 2024年6月1日,
 * 20240601, 24/06/01 (two-digit year, 20xx), 令和6年6月1日 / R6.6.1 (also H, S,
 * T; 元年), and — as "noYear" — 06/01 and 6月1日. Rejects impossible dates.
 */
export function parseDateCell(raw: string): ParsedDate | null {
  const value = raw.normalize("NFKC").trim();
  const full = (year: number, month: number, day: number): ParsedDate | null => {
    const iso = isoOf(year, month, day);
    return iso ? { kind: "full", iso } : null;
  };

  let m =
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(value) ??
    /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(value) ??
    /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (m) return full(Number(m[1]), Number(m[2]), Number(m[3]));

  m = /^(令和|平成|昭和|大正|[rhst])\s*(元|\d{1,2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})日?$/i.exec(value);
  if (m) {
    const base = ERA_BASE[m[1].toLowerCase()];
    const eraYear = m[2] === "元" ? 1 : Number(m[2]);
    return eraYear >= 1 ? full(base + eraYear, Number(m[3]), Number(m[4])) : null;
  }

  // YY/M/D. A first part of 12 or less could as well be the month of an
  // American MM/DD/YY (06/01/24), so only 13 and up is read as a year.
  m = /^(\d{2})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (m) return Number(m[1]) >= 13 ? full(2000 + Number(m[1]), Number(m[2]), Number(m[3])) : null;

  m = /^(\d{1,2})[-/](\d{1,2})$/.exec(value) ?? /^(\d{1,2})月(\d{1,2})日$/.exec(value);
  if (m) {
    const [month, day] = [Number(m[1]), Number(m[2])];
    // Leap day included: 2/29 is valid in some year; the year check happens once it is known.
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return { kind: "noYear", month, day };
  }
  return null;
}

/** A date cell as `YYYY-MM-DD`, or null when it is unreadable or has no year. */
export function normaliseDate(raw: string): string | null {
  const parsed = parseDateCell(raw);
  return parsed?.kind === "full" ? parsed.iso : null;
}

/**
 * Reads an amount cell: everything parseAmount accepts, plus ▲1,000 / △1,000 /
 * ▼1,000 / (1,000) for negative amounts (refunds), a leading +, and trailing
 * zero decimals (1000.0, 1,000.00). A real fraction (1000.5) is rejected: yen
 * have no sub-unit, so rounding it would hide a misread.
 */
export function parseStatementAmount(raw: string): number | null {
  let value = raw.normalize("NFKC").trim();
  let negative = false;
  const bracketed = /^\((.*)\)$/.exec(value);
  if (bracketed) {
    negative = true;
    value = bracketed[1].trim();
  }
  if (/^[▲△▼]/.test(value)) {
    negative = !negative;
    value = value.slice(1).trim();
  }
  value = value.replace(/^\+/, "").replace(/(\.0+)(?=\s*円?$|$)/, "");
  const n = parseAmount(value);
  if (n === null) return null;
  // A sign typed inside the brackets as well (▲(1,000), (-1,000)) is not a format we know.
  if (negative && n < 0) return null;
  return negative ? -n : n;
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

export type ParsedStatement = {
  rows: StatementRow[];
  errors: RowError[];
  /** Lines with money in and none out (bank statements): not expenses, skipped without an error. */
  skippedDeposits: number;
};

/** Upper bound on rows taken from one file. */
export const MAX_STATEMENT_ROWS = 5000;

export type ReadOptions = {
  /** Physical line of each table row in the source file; defaults to the row index + 1. */
  lineNumbers?: readonly number[];
  /** The uploaded file's name: its 4-digit year fills in dates that have none. */
  fileName?: string;
};

/** The year most rows' complete dates share; ties go to the later year. Null with no complete date. */
function commonYear(years: readonly number[]): number | null {
  const counts = new Map<number, number>();
  for (const y of years) counts.set(y, (counts.get(y) ?? 0) + 1);
  let best: number | null = null;
  for (const [year, count] of counts) {
    if (best === null || count > counts.get(best)! || (count === counts.get(best) && year > best)) best = year;
  }
  return best;
}

/**
 * First 20xx in a file name such as `meisai_2024-06.csv`, or null. A name with
 * several years (`2023-2024.csv`) gives the first, which is taken to be the year
 * the statement starts in.
 */
function yearFromFileName(name: string | undefined): number | null {
  const match = name ? /(?<!\d)(20\d{2})(?!\d)/.exec(name.normalize("NFKC")) : null;
  return match ? Number(match[1]) : null;
}

/**
 * Turns a raw table into statement rows. Blank lines are skipped silently; bad
 * lines are reported. Bank-style tables with a separate deposit column keep
 * only the withdrawals: a line with money in and none out is not an expense, so
 * it is skipped without a message.
 */
export function readStatement(table: RawTable, options: ReadOptions = {}): ParsedStatement {
  const header = findHeader(table);
  if (!header) {
    throw new StatementFormatError(
      "日付・摘要・金額の列が見つかりませんでした。1行目（または表の先頭）に見出しがある明細ファイルを選んでください。",
    );
  }
  const { columns } = header;
  type Pending = {
    line: number;
    date: ParsedDate | null;
    description: string;
    amount: number | null;
    sourceCategory: string | null;
  };
  const pending: Pending[] = [];
  const errors: RowError[] = [];
  let skippedDeposits = 0;

  for (let i = header.row + 1; i < table.length; i++) {
    const cells = table[i];
    const line = options.lineNumbers?.[i] ?? i + 1;
    if (cells.every((cell) => cell.trim() === "")) continue;

    const amountCell = cells[columns.amount] ?? "";
    if (columns.deposit !== undefined) {
      const deposit = parseStatementAmount(cells[columns.deposit] ?? "");
      const noWithdrawal = amountCell.trim() === "" || parseStatementAmount(amountCell) === 0;
      // Money in and nothing out: a deposit, not an expense.
      if (deposit !== null && deposit !== 0 && noWithdrawal) {
        skippedDeposits++;
        continue;
      }
    }

    const category = columns.category === undefined ? "" : normaliseCategory(cells[columns.category] ?? "");
    pending.push({
      line,
      date: parseDateCell(cells[columns.date] ?? ""),
      // Stored NFKC-normalised (half-width ｶﾅ → full-width カナ, full-width ＡＢＣ → ABC) so the
      // same shop reads and dedupes the same whichever card or bank wrote the file.
      description: truncate((cells[columns.description] ?? "").normalize("NFKC").trim(), 500),
      amount: parseStatementAmount(amountCell),
      sourceCategory: category ? truncate(category, 100) : null,
    });
  }

  // Dates without a year take the year most other lines have, else the one in the file name.
  const year =
    commonYear(pending.flatMap((p) => (p.date?.kind === "full" ? [Number(p.date.iso.slice(0, 4))] : []))) ??
    yearFromFileName(options.fileName);

  const rows: StatementRow[] = [];
  // Dates without a year follow the file's order: when the month falls back
  // from December to January the year goes up, and the other way round for a
  // newest-first file. Without this, a statement that spans New Year would put
  // its January lines eleven months early.
  let yearless = year;
  let previousMonth: number | null = null;
  for (const p of pending) {
    let date: string | null = null;
    let dateError = "日付を読み取れません";
    if (p.date?.kind === "full") date = p.date.iso;
    else if (p.date?.kind === "noYear") {
      if (yearless === null) dateError = "日付に年がなく、補える年も見つかりません";
      else {
        if (previousMonth !== null && previousMonth - p.date.month >= 6) yearless += 1;
        else if (previousMonth !== null && p.date.month - previousMonth >= 6) yearless -= 1;
        previousMonth = p.date.month;
        date = isoOf(yearless, p.date.month, p.date.day);
        if (!date) dateError = "日付を読み取れません";
      }
    }

    if (!date) errors.push({ line: p.line, reason: dateError });
    else if (!p.description) errors.push({ line: p.line, reason: "摘要が空です" });
    else if (p.amount === null) errors.push({ line: p.line, reason: "金額を読み取れません" });
    else if (p.amount === 0) errors.push({ line: p.line, reason: "金額が0円です" });
    // Same limit as the manual form; also keeps values inside the integer column.
    else if (Math.abs(p.amount) > MAX_AMOUNT_JPY) errors.push({ line: p.line, reason: "金額が大きすぎます" });
    else {
      if (rows.length >= MAX_STATEMENT_ROWS) {
        throw new StatementFormatError(`1つのファイルで取り込めるのは${MAX_STATEMENT_ROWS.toLocaleString("ja-JP")}行までです。`);
      }
      rows.push({ line: p.line, date, description: p.description, amountJpy: p.amount, sourceCategory: p.sourceCategory });
    }
  }
  return { rows, errors, skippedDeposits };
}

export class StatementFormatError extends Error {}

/**
 * Text for the dedupe key: date, amount, description and the line's order among
 * identical ones. A date that had no year in the file is keyed by the year it was
 * given, so the same file named for another year imports as new lines. It does not say which card or account a line came from, so two
 * cards with an identical charge on one day dedupe against each other when
 * imported separately; the occurrence number keeps genuinely repeated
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
