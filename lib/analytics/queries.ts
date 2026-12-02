import "server-only";
import { cache } from "react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { listCategories } from "@/lib/expenses/queries";
import { isYearMonth, shiftYearMonth, yearMonthOf, type YearMonth } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/database.types";
import { currentYear, parseReportPeriod, periodMonths, previousYearPeriod, yearsOf, type ReportPeriod } from "./period";
import { buildReport, type ReportData } from "./report";
import {
  categoryBreakdown,
  fillMonths,
  monthKey,
  monthsEndingAt,
  type CategoryShare,
  type MonthTotal,
} from "./summary";

/** How many months the trend chart shows. */
export const TREND_MONTHS = 6;

/**
 * The month the dashboard opens on: the `?month=` value when valid, else the
 * latest month that has confirmed expenses, else the current month (Japan time).
 */
export const resolveDashboardMonth = cache(async (requested: string | string[] | undefined): Promise<YearMonth> => {
  if (isYearMonth(requested)) return requested;
  const user = await getCurrentUser();
  const supabase = await createClient();
  const { data } = await supabase
    .from("monthly_expense_totals")
    .select("month")
    .eq("user_id", user.id)
    .order("month", { ascending: false })
    .limit(1)
    .maybeSingle();
  const latest = data?.month?.slice(0, 7);
  // Already request-time: createClient() awaited connection().
  return isYearMonth(latest) ? latest : yearMonthOf(new Date());
});

export type DashboardData = {
  month: YearMonth;
  /** Confirmed totals for the selected month. */
  current: { total: number; count: number; csv: number; receipt: number; manual: number };
  /** Total of the month before, for the change figure. */
  previous: { month: YearMonth | null; total: number };
  /** Oldest first, ending with the selected month. */
  trend: MonthTotal[];
  categories: CategoryShare[];
  /** Receipts read by AI and not yet confirmed (any month). */
  pendingReceipts: number;
  recentUploads: Pick<Tables<"uploads">, "id" | "kind" | "file_name" | "status" | "row_count" | "created_at">[];
};

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Confirmed totals per month in [from, to], oldest first. Reused by reports (KO-12). */
export async function getMonthlyTotals(supabase: Supabase, userId: string, from: YearMonth, to: YearMonth) {
  const { data, error } = await supabase
    .from("monthly_expense_totals")
    .select("month, total_jpy, expense_count, csv_count, receipt_count, manual_count")
    .eq("user_id", userId)
    .gte("month", monthKey(from))
    .lte("month", monthKey(to))
    .order("month");
  if (error) throw new Error(`月別の集計を読み込めませんでした: ${error.message}`);
  return data;
}

/**
 * Confirmed totals per account category and month in [from, to]. One query for
 * the whole range (the view has one row per user, month and category), so
 * nothing has to query month by month. Reused by reports (KO-12).
 */
export async function getCategoryMonthTotals(supabase: Supabase, userId: string, from: YearMonth, to: YearMonth) {
  const { data, error } = await supabase
    .from("monthly_category_totals")
    .select("month, category_code, category_name, sort_order, total_jpy")
    .eq("user_id", userId)
    .gte("month", monthKey(from))
    .lte("month", monthKey(to));
  if (error) throw new Error(`勘定科目別の集計を読み込めませんでした: ${error.message}`);
  return data;
}

/** Confirmed totals per account category for one month. */
export function getCategoryTotals(supabase: Supabase, userId: string, month: YearMonth) {
  return getCategoryMonthTotals(supabase, userId, month, month);
}

export async function getDashboardData(month: YearMonth): Promise<DashboardData> {
  const user = await getCurrentUser();
  const supabase = await createClient();
  const months = monthsEndingAt(month, TREND_MONTHS);
  // Null only at the start of the supported range (2000-01).
  const previousMonth = shiftYearMonth(month, -1);

  const [totals, categories, pending, uploads] = await Promise.all([
    getMonthlyTotals(supabase, user.id, months[0], month),
    getCategoryTotals(supabase, user.id, month),
    supabase
      .from("expenses")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .eq("source", "receipt")
      .eq("status", "pending_review"),
    supabase
      .from("uploads")
      .select("id, kind, file_name, status, row_count, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .order("file_name")
      .limit(3),
  ]);
  for (const result of [pending, uploads]) {
    if (result.error) throw new Error(`ダッシュボードを読み込めませんでした: ${result.error.message}`);
  }

  const currentRow = totals.find((row) => row.month === monthKey(month));
  const previousRow = previousMonth ? totals.find((row) => row.month === monthKey(previousMonth)) : undefined;

  return {
    month,
    current: {
      total: currentRow?.total_jpy ?? 0,
      count: currentRow?.expense_count ?? 0,
      csv: currentRow?.csv_count ?? 0,
      receipt: currentRow?.receipt_count ?? 0,
      manual: currentRow?.manual_count ?? 0,
    },
    previous: { month: previousMonth, total: previousRow?.total_jpy ?? 0 },
    trend: fillMonths(months, totals),
    categories: categoryBreakdown(categories),
    pendingReceipts: pending.count ?? 0,
    recentUploads: uploads.data ?? [],
  };
}

/**
 * Years that have confirmed expenses, newest first. Deduplicated per request:
 * the period picker and the default period both need it.
 */
export const getReportYears = cache(async (): Promise<number[]> => {
  const user = await getCurrentUser();
  const supabase = await createClient();
  // One row per month with data: even decades of history are a few hundred rows.
  const { data, error } = await supabase
    .from("monthly_expense_totals")
    .select("month")
    .eq("user_id", user.id)
    .order("month", { ascending: false });
  if (error) throw new Error(`集計できる年を読み込めませんでした: ${error.message}`);
  return yearsOf(data.map((row) => row.month));
});

/**
 * The period the report opens on: the `?period=` value when valid, else the
 * whole latest year that has confirmed expenses (the usual view when preparing
 * the tax return), else the current year (Japan time).
 */
export const resolveReportPeriod = cache(async (requested: string | string[] | undefined): Promise<ReportPeriod> => {
  const parsed = parseReportPeriod(requested);
  if (parsed) return parsed;
  const [latest] = await getReportYears();
  // Already request-time: createClient() awaited connection().
  return { year: latest ?? currentYear(new Date()), kind: "year" };
});

export async function getReportData(period: ReportPeriod): Promise<ReportData> {
  const user = await getCurrentUser();
  const supabase = await createClient();
  const months = periodMonths(period);
  const previous = previousYearPeriod(period);
  // One range covers the period and the same months a year earlier. For a
  // half-year it also takes the other half of the earlier year: a few more rows,
  // but still one query each (at most 24 months × the account categories).
  const from = previous ? periodMonths(previous)[0] : months[0];
  const to = months[months.length - 1];

  const [categoryRows, monthRows, categories] = await Promise.all([
    getCategoryMonthTotals(supabase, user.id, from, to),
    getMonthlyTotals(supabase, user.id, from, to),
    listCategories(),
  ]);
  return buildReport({ period, categoryRows, monthRows, categories });
}
