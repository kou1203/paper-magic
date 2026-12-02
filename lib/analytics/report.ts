import { formatJPY, type YearMonth } from "@/lib/format";
import { periodMonths, previousYearPeriod, type ReportPeriod } from "./period";
import { categoryBreakdown, changeRatio, formatChange, roundedPercent, type CategoryShare } from "./summary";

/** One row of the `monthly_category_totals` view: an account category in one month. */
export type CategoryMonthRow = {
  /** Month key `YYYY-MM-01`. */
  month: string | null;
  category_code: string | null;
  category_name: string | null;
  sort_order: number | null;
  total_jpy: number | null;
};

/** One row of the `monthly_expense_totals` view: the whole month, all categories. */
export type MonthTotalRow = { month: string | null; total_jpy: number | null };

/** An account category (勘定科目) from the master table. */
export type MasterCategory = { code: string; name: string };

export type MonthComparison = {
  month: YearMonth;
  /** The same month a year earlier. Null at the start of the supported range. */
  previousMonth: YearMonth | null;
  /** Confirmed total of the month. Null when the month has no confirmed expenses. */
  current: number | null;
  /** Confirmed total of `previousMonth`. Null when that month has no confirmed expenses. */
  previous: number | null;
};

export type CategoryChange = {
  code: string;
  name: string;
  previous: number;
  current: number;
  /** `current − previous`. */
  diff: number;
  /** `diff` as a fraction of the previous amount. Null when the previous amount is 0. */
  ratio: number | null;
};

export type MonthOverMonth = {
  /** The month before `current`. */
  previous: YearMonth;
  /** The last month of the period. */
  current: YearMonth;
  rows: CategoryChange[];
};

export type CategoryTotal = { code: string; name: string; total: number };

export type ReportData = {
  period: ReportPeriod;
  /** Net total of the period: every account category, refunds included. */
  total: number;
  /** Whether the period has any confirmed expense at all. */
  hasData: boolean;
  /** Donut and legend: top five categories, then その他; refund categories last. */
  breakdown: CategoryShare[];
  /** One entry per month of the period, next to the same month a year earlier. */
  yearOverYear: MonthComparison[];
  /** The year `yearOverYear.previous` belongs to. Null at the start of the supported range. */
  previousYear: number | null;
  monthOverMonth: MonthOverMonth;
  /** Every account category in master order, 0 for the ones without expenses. */
  categoryTotals: CategoryTotal[];
};

type Cell = { code: string; name: string; order: number; total: number };

/** Month (`YYYY-MM`) → category code → amount. */
type MonthIndex = Map<string, Map<string, Cell>>;

function indexRows(rows: readonly CategoryMonthRow[]): MonthIndex {
  const index: MonthIndex = new Map();
  for (const row of rows) {
    const month = row.month?.slice(0, 7);
    if (!month) continue;
    const code = row.category_code ?? "unknown";
    const cells = index.get(month) ?? new Map<string, Cell>();
    index.set(month, cells);
    const amount = row.total_jpy ?? 0;
    const cell = cells.get(code);
    if (cell) cell.total += amount;
    else {
      cells.set(code, {
        code,
        name: row.category_name ?? "不明",
        order: row.sort_order ?? Number.MAX_SAFE_INTEGER,
        total: amount,
      });
    }
  }
  return index;
}

/** Amount per category summed over `months`. */
function sumCategories(index: MonthIndex, months: readonly string[]): Map<string, Cell> {
  const sums = new Map<string, Cell>();
  for (const month of months) {
    for (const cell of index.get(month)?.values() ?? []) {
      const sum = sums.get(cell.code);
      if (sum) sum.total += cell.total;
      else sums.set(cell.code, { ...cell });
    }
  }
  return sums;
}

/** Month (`YYYY-MM`) → total of the month. Months without expenses are absent, not 0. */
function indexMonthTotals(rows: readonly MonthTotalRow[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const month = row.month?.slice(0, 7);
    if (month) totals.set(month, (totals.get(month) ?? 0) + (row.total_jpy ?? 0));
  }
  return totals;
}

/**
 * Everything the report screen shows, from view rows that cover the period and
 * the same months a year earlier. Pure: no database access, so the sums (which
 * must agree with the imported statements) can be unit tested.
 *
 * `categoryRows` feed the donut and both category tables, so the category
 * totals always add up to `total`; `monthRows` feed the year-over-year bars,
 * the same figures the dashboard shows. `categories` is the master list in
 * display order.
 */
export function buildReport({
  period,
  categoryRows,
  monthRows,
  categories,
}: {
  period: ReportPeriod;
  categoryRows: readonly CategoryMonthRow[];
  monthRows: readonly MonthTotalRow[];
  categories: readonly MasterCategory[];
}): ReportData {
  const index = indexRows(categoryRows);
  const monthTotals = indexMonthTotals(monthRows);
  const months = periodMonths(period);
  const previousPeriod = previousYearPeriod(period);
  const previousMonths = previousPeriod ? periodMonths(previousPeriod) : null;

  const sums = sumCategories(index, months);
  let total = 0;
  for (const cell of sums.values()) total += cell.total;

  // Master order first, then anything the master does not know (should not happen).
  const position = new Map(categories.map((c, i) => [c.code, i]));
  const byMaster = (a: Cell, b: Cell) =>
    (position.get(a.code) ?? categories.length) - (position.get(b.code) ?? categories.length) ||
    a.order - b.order ||
    a.code.localeCompare(b.code);
  const names = new Map(categories.map((c) => [c.code, c.name]));
  const nameOf = (cell: Cell) => names.get(cell.code) ?? cell.name;

  const categoryTotals: CategoryTotal[] = categories.map((c) => ({
    code: c.code,
    name: c.name,
    total: sums.get(c.code)?.total ?? 0,
  }));
  for (const cell of [...sums.values()].filter((c) => !names.has(c.code)).sort(byMaster)) {
    categoryTotals.push({ code: cell.code, name: cell.name, total: cell.total });
  }

  // Two consecutive months of the period (a period has at least six months).
  // The comparison ends at the latest month that has data, so a year that is
  // still running (no December yet) is not shown as everything falling by 100%.
  // The first month is never the end: its predecessor lies outside the period.
  // With no data after the first month, it falls back to the period's last month.
  const lastWithData = months.map((m, i) => (i > 0 && index.has(m) ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  const currentIndex = lastWithData > 0 ? lastWithData : months.length - 1;
  const current = months[currentIndex];
  const previous = months[currentIndex - 1];
  const merged = new Map<string, { cell: Cell; previous: number; current: number }>();
  for (const cell of index.get(previous)?.values() ?? []) {
    merged.set(cell.code, { cell, previous: cell.total, current: 0 });
  }
  for (const cell of index.get(current)?.values() ?? []) {
    const entry = merged.get(cell.code);
    if (entry) entry.current = cell.total;
    else merged.set(cell.code, { cell, previous: 0, current: cell.total });
  }
  const changes: CategoryChange[] = [...merged.values()]
    .filter((entry) => entry.previous !== 0 || entry.current !== 0)
    .sort((a, b) => byMaster(a.cell, b.cell))
    .map((entry) => ({
      code: entry.cell.code,
      name: nameOf(entry.cell),
      previous: entry.previous,
      current: entry.current,
      diff: entry.current - entry.previous,
      ratio: changeRatio(entry.current, entry.previous),
    }));

  return {
    period,
    total,
    hasData: months.some((month) => index.has(month)),
    breakdown: categoryBreakdown(
      [...sums.values()].map((c) => ({
        category_code: c.code,
        category_name: nameOf(c),
        sort_order: c.order,
        total_jpy: c.total,
      })),
    ),
    yearOverYear: months.map((month, i) => {
      const previousMonth = previousMonths?.[i] ?? null;
      return {
        month,
        previousMonth,
        current: monthTotals.get(month) ?? null,
        previous: previousMonth ? (monthTotals.get(previousMonth) ?? null) : null,
      };
    }),
    previousYear: previousPeriod?.year ?? null,
    monthOverMonth: { previous, current, rows: changes },
    categoryTotals,
  };
}

export type ChangeTone = "up" | "down" | "flat";

/**
 * Changes smaller than this many percent (as displayed, one decimal) count as
 * flat: the design greys out a +0.8% change rather than colouring it.
 */
const FLAT_PERCENT = 1;

/**
 * Colour class of a change: more is "up" (blue), less is "down" (green), and a
 * move too small to matter, or none, is "flat" (grey). Without a previous
 * amount there is no rate, so the direction alone decides.
 */
export function changeTone({ diff, ratio }: Pick<CategoryChange, "diff" | "ratio">): ChangeTone {
  if (diff === 0) return "flat";
  if (ratio !== null && Math.abs(roundedPercent(ratio)) < FLAT_PERCENT) return "flat";
  return diff > 0 ? "up" : "down";
}

/** `＋¥14,000(＋29.2%)`, `−¥5,780(−21.5%)`, `±¥0(±0.0%)`; the rate is "—" when nothing came before. */
export function formatChangeAmount(diff: number, ratio: number | null): string {
  const amount = diff === 0 ? "±¥0" : `${diff > 0 ? "＋" : ""}${formatJPY(diff)}`;
  return `${amount}(${formatChange(ratio)})`;
}
