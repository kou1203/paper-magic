import type { MonthComparison } from "@/lib/analytics/report";
import { formatJPY, formatMonthShort, formatYearMonth, type YearMonth } from "@/lib/format";

const PLOT_HEIGHT = 170;
/** The tallest bar stops short of the top, as in the design (143 of 170px). */
const BAR_MAX_HEIGHT = 143;
/** Months from which the bars and gaps shrink: a half-year has room, a whole year does not. */
const DENSE_FROM = 7;

type Column = {
  year: number;
  swatch: string;
  /** The calendar month this column's bar stands for. */
  monthOf: (d: MonthComparison) => YearMonth | null;
  /** Null when that month has no confirmed expenses. */
  valueOf: (d: MonthComparison) => number | null;
};

/**
 * Two columns per month: the same month a year earlier (grey) next to this
 * year's (blue). A year that has no expenses in a month gets no bar at all, so
 * the other year's bar stands alone instead of being measured against an empty
 * one. The last month is emphasised: it is the one the month-over-month table
 * compares. The plot is hidden from assistive tech; the same numbers are in
 * the visually hidden table.
 */
export function YearOverYearChart({
  data,
  year,
  previousYear,
}: {
  data: MonthComparison[];
  year: number;
  /** Null at the start of the supported range, where there is no earlier year. */
  previousYear: number | null;
}) {
  const dense = data.length >= DENSE_FROM;
  const max = Math.max(0, ...data.flatMap((d) => [d.current ?? 0, d.previous ?? 0]));
  const last = data.at(-1)?.month;

  // At least 2px for any positive amount, so a small month is still visible.
  // Refund-heavy months can be negative: they are drawn empty.
  const heightOf = (value: number) =>
    max === 0 || value <= 0 ? 0 : Math.max(2, Math.round((value / max) * BAR_MAX_HEIGHT));

  const thisYear: Column = { year, swatch: "bg-primary", monthOf: (d) => d.month, valueOf: (d) => d.current };
  const lastYear: Column | null =
    previousYear === null
      ? null
      : { year: previousYear, swatch: "bg-line", monthOf: (d) => d.previousMonth, valueOf: (d) => d.previous };
  // Earlier year first, so its bar sits to the left.
  const columns = lastYear ? [lastYear, thisYear] : [thisYear];

  return (
    <figure className="m-0">
      <p className="mb-[18px] text-[11px] tracking-[0.06em] text-muted">
        {columns.map((column, index) => (
          <span key={column.year}>
            <span
              aria-hidden
              className={[
                "print-exact inline-block size-[9px]",
                column.swatch,
                index === 0 ? "mr-[5px]" : "mr-[5px] ml-4",
              ].join(" ")}
            />
            {column.year}年
          </span>
        ))}
      </p>
      <div
        aria-hidden
        className={["print-exact flex items-end border-b border-line px-1.5", dense ? "gap-2" : "gap-5"].join(" ")}
        style={{ height: PLOT_HEIGHT }}
      >
        {data.map((d) => (
          <div
            key={d.month}
            className={["flex h-full min-w-0 flex-1 items-end justify-center", dense ? "gap-[3px]" : "gap-[5px]"].join(" ")}
          >
            {columns.map((column) => {
              const value = column.valueOf(d);
              const month = column.monthOf(d);
              if (value === null || month === null) return null;
              return (
                <div
                  key={column.year}
                  title={`${formatYearMonth(month)} ${formatJPY(value)}`}
                  className={["min-w-0 flex-1", dense ? "max-w-3.5" : "max-w-[22px]", column.swatch].join(" ")}
                  style={{ height: heightOf(value) }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div aria-hidden className={["flex px-1.5 pt-2", dense ? "gap-2" : "gap-5"].join(" ")}>
        {data.map((d) => (
          <span
            key={d.month}
            className={[
              "min-w-0 flex-1 text-center",
              d.month === last ? "text-[11.5px] font-bold text-ink" : "text-[11px] text-muted",
            ].join(" ")}
          >
            {formatMonthShort(d.month)}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>前年同月比較（月別の経費合計、確定済み）</caption>
        <thead>
          <tr>
            <th scope="col">月</th>
            {columns.map((column) => (
              <th key={column.year} scope="col">
                {column.year}年
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.month}>
              <th scope="row">{formatMonthShort(d.month)}</th>
              {columns.map((column) => {
                const value = column.valueOf(d);
                return <td key={column.year}>{value === null ? "データなし" : formatJPY(value)}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
