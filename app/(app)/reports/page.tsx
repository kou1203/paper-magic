import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { CategoryDonut } from "@/components/charts/CategoryDonut";
import { YearOverYearChart } from "@/components/charts/YearOverYearChart";
import { PageBody, PageHeader } from "@/components/layout/PageHeader";
import { CardTitle } from "@/components/ui/Card";
import { EmptyPanelText } from "@/components/ui/EmptyPanelText";
import { getReportData, getReportYears, resolveReportPeriod } from "@/lib/analytics/queries";
import { formatPeriod, formatPeriodParam, periodOptions } from "@/lib/analytics/period";
import { changeTone, formatChangeAmount, type ChangeTone, type ReportData } from "@/lib/analytics/report";
import { formatJPY, formatMonthShort } from "@/lib/format";
import { PrintButton } from "./PrintButton";

export const metadata: Metadata = { title: "レポート" };

type SearchParams = PageProps<"/reports">["searchParams"];

const PANEL = "border border-line bg-white px-6 pt-[22px] pb-5 break-inside-avoid";
const TH = "py-2 text-[11.5px] font-semibold tracking-[0.1em] text-muted";
const TONE: Record<ChangeTone, string> = { up: "text-primary-text", down: "text-success", flat: "text-muted" };

async function PeriodPicker({ searchParams }: { searchParams: SearchParams }) {
  const period = await resolveReportPeriod((await searchParams).period);
  const options = periodOptions(await getReportYears(), period);
  // A plain GET form: works without JavaScript and keeps the period in the URL.
  return (
    <form method="get" className="flex items-center gap-2 print:hidden">
      <label htmlFor="period" className="sr-only">
        期間
      </label>
      <select
        id="period"
        name="period"
        defaultValue={formatPeriodParam(period)}
        className="h-[34px] border border-line bg-paper px-2.5 text-[13px]"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className="h-[34px] cursor-pointer border border-line bg-paper px-3 text-[13px] font-semibold hover:bg-canvas"
      >
        表示
      </button>
    </form>
  );
}

function MonthOverMonth({ data }: { data: ReportData }) {
  const { previous, current, rows } = data.monthOverMonth;
  return (
    <section className={PANEL}>
      <CardTitle note={`${formatMonthShort(previous)} → ${formatMonthShort(current)}`}>カテゴリ別 前月比</CardTitle>
      {rows.length === 0 ? (
        <EmptyPanelText>この2か月の確定済み経費はありません</EmptyPanelText>
      ) : (
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line text-right">
              <th scope="col" className={`${TH} text-left`}>
                勘定科目
              </th>
              <th scope="col" className={TH}>
                {formatMonthShort(previous)}
              </th>
              <th scope="col" className={TH}>
                {formatMonthShort(current)}
              </th>
              <th scope="col" className={TH}>
                増減額（増減率）
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.code} className="border-b border-dashed border-line text-right last:border-b-0">
                <th scope="row" className="py-2.5 text-left font-normal">
                  {row.name}
                </th>
                <td className="num py-2.5">{formatJPY(row.previous)}</td>
                <td className="num py-2.5">{formatJPY(row.current)}</td>
                <td className={`num print-exact py-2.5 font-semibold ${TONE[changeTone(row)]}`}>
                  {formatChangeAmount(row.diff, row.ratio)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function CategoryTotals({ data }: { data: ReportData }) {
  return (
    <section className={PANEL}>
      <CardTitle note={`${formatPeriod(data.period)}・確定申告の決算書に転記する金額`}>勘定科目別 合計</CardTitle>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-line text-right">
            <th scope="col" className={`${TH} text-left`}>
              勘定科目
            </th>
            <th scope="col" className={TH}>
              金額
            </th>
          </tr>
        </thead>
        <tbody>
          {data.categoryTotals.map((c) => (
            <tr key={c.code} className="border-b border-dashed border-line text-right">
              <th scope="row" className="py-2.5 text-left font-normal">
                {c.name}
              </th>
              <td className="num py-2.5">{formatJPY(c.total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="text-right font-bold">
            <th scope="row" className="pt-3 text-left">
              合計
            </th>
            <td className="num pt-3">{formatJPY(data.total)}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

async function ReportContent({ searchParams }: { searchParams: SearchParams }) {
  const period = await resolveReportPeriod((await searchParams).period);
  await connection();
  const data = await getReportData(period);
  const label = formatPeriod(period);

  if (!data.hasData) {
    return (
      <section className={PANEL}>
        <EmptyPanelText>{label}の確定済み経費はありません</EmptyPanelText>
      </section>
    );
  }
  return (
    <>
      <h2 className="sr-only">{label}のレポート</h2>
      <p className="hidden font-serif text-lg font-bold print:block">{label} 経費レポート</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1.4fr] print:grid-cols-[1fr_1.4fr]">
        <section className={PANEL}>
          <CardTitle note={label}>カテゴリ構成比</CardTitle>
          <CategoryDonut items={data.breakdown} total={data.total} />
        </section>
        <section className={PANEL}>
          <CardTitle note="前年と当年（単位:円）">前年同月比較</CardTitle>
          <YearOverYearChart data={data.yearOverYear} year={period.year} previousYear={data.previousYear} />
        </section>
      </div>
      <MonthOverMonth data={data} />
      <CategoryTotals data={data} />
    </>
  );
}

export default function ReportsPage({ searchParams }: PageProps<"/reports">) {
  return (
    <>
      <PageHeader
        title="レポート"
        actions={
          <>
            <Suspense fallback={<div aria-hidden className="h-[34px] w-40 border border-line bg-paper" />}>
              <PeriodPicker searchParams={searchParams} />
            </Suspense>
            <div className="print:hidden">
              <PrintButton />
            </div>
          </>
        }
      />
      <PageBody>
        <Suspense fallback={<div aria-hidden className="h-72 border border-line bg-white" />}>
          <ReportContent searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}
