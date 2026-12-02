import { MAX_YEAR, MIN_YEAR, yearMonthOf, type YearMonth } from "@/lib/format";

/**
 * Which part of a calendar year a report covers: the whole year (通年), the
 * first half (上半期, 1–6月) or the second half (下半期, 7–12月).
 */
export type PeriodKind = "year" | "h1" | "h2";

export type ReportPeriod = { year: number; kind: PeriodKind };

export type PeriodOption = { value: string; label: string };

/** `2024` (whole year), `2024-H1` or `2024-H2`. */
const PERIOD_PATTERN = /^(\d{4})(?:-(H[12]))?$/;

const KIND_LABEL: Record<PeriodKind, string> = { year: "通年", h1: "上半期", h2: "下半期" };

/** Within the range every other month helper in lib/format.ts supports. */
function isSupportedYear(year: number): boolean {
  return Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR;
}

/**
 * Reads a `?period=` query value (`2024`, `2024-H1`, `2024-H2`). Null when the
 * value is missing, repeated, malformed or outside the supported years, so the
 * caller can fall back to its default.
 */
export function parseReportPeriod(value: unknown): ReportPeriod | null {
  if (typeof value !== "string") return null;
  const match = PERIOD_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  if (!isSupportedYear(year)) return null;
  return { year, kind: match[2] === "H1" ? "h1" : match[2] === "H2" ? "h2" : "year" };
}

/** The `?period=` value for a period (the inverse of parseReportPeriod). */
export function formatPeriodParam({ year, kind }: ReportPeriod): string {
  return kind === "year" ? String(year) : `${year}-${kind.toUpperCase()}`;
}

/** `2024年通年`, `2024年上半期` or `2024年下半期`. */
export function formatPeriod({ year, kind }: ReportPeriod): string {
  return `${year}年${KIND_LABEL[kind]}`;
}

function yearMonth(year: number, month: number): YearMonth {
  return `${year}-${String(month).padStart(2, "0")}` as YearMonth;
}

/** The months a period covers, oldest first: 6 for a half-year, 12 for a whole year. */
export function periodMonths({ year, kind }: ReportPeriod): YearMonth[] {
  if (!isSupportedYear(year)) {
    throw new RangeError(`${MIN_YEAR}〜${MAX_YEAR}年で指定してください: ${year}`);
  }
  const first = kind === "h2" ? 7 : 1;
  const count = kind === "year" ? 12 : 6;
  return Array.from({ length: count }, (_, i) => yearMonth(year, first + i));
}

/**
 * The same part of the year before. Null at the start of the supported range,
 * where there is no earlier year to compare with.
 */
export function previousYearPeriod({ year, kind }: ReportPeriod): ReportPeriod | null {
  return isSupportedYear(year - 1) ? { year: year - 1, kind } : null;
}

/** The year `now` falls in, in Japan time. */
export function currentYear(now: Date): number {
  return Number(yearMonthOf(now).slice(0, 4));
}

/**
 * Years that appear in view month keys (`YYYY-MM-01`), newest first and
 * without repeats. Anything that is not a supported month key is ignored.
 */
export function yearsOf(months: readonly (string | null)[]): number[] {
  const years = new Set<number>();
  for (const month of months) {
    if (month === null || !/^\d{4}-\d{2}/.test(month)) continue;
    const year = Number(month.slice(0, 4));
    if (isSupportedYear(year)) years.add(year);
  }
  return [...years].sort((a, b) => b - a);
}

/**
 * Choices for the period picker: every given year as 通年, 上半期, 下半期,
 * newest year first. The selected period's year is always included, so the
 * picker can show it even when that year has no data (a typed URL, or a new
 * account that has none yet).
 */
export function periodOptions(years: readonly number[], selected: ReportPeriod): PeriodOption[] {
  const all = [...new Set([...years, selected.year])].sort((a, b) => b - a);
  return all.flatMap((year) =>
    (["year", "h1", "h2"] as const).map((kind) => {
      const period = { year, kind };
      return { value: formatPeriodParam(period), label: formatPeriod(period) };
    }),
  );
}
