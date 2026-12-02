import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsvStatement } from "@/lib/import/parse";
import type { ReportPeriod } from "./period";
import {
  buildReport,
  changeTone,
  formatChangeAmount,
  type CategoryMonthRow,
  type MasterCategory,
  type MonthTotalRow,
} from "./report";
import { changeRatio } from "./summary";

/** `account_categories` as seeded by supabase/migrations/20261124130438_core_schema.sql. */
const SEED = [
  ["outsourcing", "外注費", 10],
  ["travel", "旅費交通費", 20],
  ["communication", "通信費", 30],
  ["supplies", "消耗品費", 40],
  ["meeting", "会議費", 50],
  ["entertainment", "接待交際費", 60],
  ["utilities", "水道光熱費", 70],
  ["insurance", "損害保険料", 80],
  ["books", "新聞図書費", 90],
  ["rent", "地代家賃", 100],
  ["fees", "支払手数料", 110],
  ["misc", "雑費", 120],
] as const;

const MASTER: MasterCategory[] = SEED.map(([code, name]) => ({ code, name }));
const META = new Map<string, { name: string; sort: number }>(SEED.map(([code, name, sort]) => [code, { name, sort }]));

type Entry = readonly [month: string, code: string, amount: number];

/** What the two database views would return for these expenses (one row per month and category). */
function views(entries: readonly Entry[]): { categoryRows: CategoryMonthRow[]; monthRows: MonthTotalRow[] } {
  const byCategory = new Map<string, CategoryMonthRow>();
  const byMonth = new Map<string, MonthTotalRow>();
  for (const [month, code, amount] of entries) {
    const key = `${month}/${code}`;
    const meta = META.get(code);
    const row = byCategory.get(key) ?? {
      month: `${month}-01`,
      category_code: code,
      category_name: meta?.name ?? code,
      sort_order: meta?.sort ?? null,
      total_jpy: 0,
    };
    row.total_jpy = (row.total_jpy ?? 0) + amount;
    byCategory.set(key, row);
    const total = byMonth.get(month) ?? { month: `${month}-01`, total_jpy: 0 };
    total.total_jpy = (total.total_jpy ?? 0) + amount;
    byMonth.set(month, total);
  }
  return { categoryRows: [...byCategory.values()], monthRows: [...byMonth.values()] };
}

function report(period: ReportPeriod, entries: readonly Entry[]) {
  return buildReport({ period, ...views(entries), categories: MASTER });
}

const H1_2024: ReportPeriod = { year: 2024, kind: "h1" };
const YEAR_2024: ReportPeriod = { year: 2024, kind: "year" };

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

describe("buildReport: totals by account category", () => {
  const entries: Entry[] = [
    ["2024-01", "outsourcing", 100000],
    ["2024-03", "travel", 20000],
    ["2024-03", "travel", 5000],
    ["2024-06", "communication", 8000],
  ];

  it("adds up each category over the period and keeps the master order", () => {
    const { categoryTotals, total } = report(H1_2024, entries);
    expect(categoryTotals.map((c) => c.code)).toEqual(SEED.map(([code]) => code));
    expect(Object.fromEntries(categoryTotals.map((c) => [c.code, c.total]))).toMatchObject({
      outsourcing: 100000,
      travel: 25000,
      communication: 8000,
      supplies: 0,
    });
    expect(total).toBe(133000);
    expect(sum(categoryTotals.map((c) => c.total))).toBe(total);
  });

  it("lists categories without expenses with 0, so every account is on the sheet", () => {
    const { categoryTotals } = report(H1_2024, entries);
    expect(categoryTotals).toHaveLength(12);
    expect(categoryTotals.find((c) => c.code === "rent")).toEqual({ code: "rent", name: "地代家賃", total: 0 });
  });

  it("counts only the months of the period", () => {
    const { total, categoryTotals } = report(H1_2024, [
      ...entries,
      ["2023-12", "outsourcing", 999], // the month before
      ["2024-07", "outsourcing", 888], // the other half of the year
      ["2023-03", "travel", 777], // same month, a year earlier
    ]);
    expect(total).toBe(133000);
    expect(categoryTotals.find((c) => c.code === "outsourcing")?.total).toBe(100000);
  });

  it("shows a refund-heavy category as negative and still adds up to the total", () => {
    const { categoryTotals, total } = report(H1_2024, [
      ["2024-06", "meeting", 10000],
      ["2024-06", "supplies", -3000],
    ]);
    expect(categoryTotals.find((c) => c.code === "supplies")?.total).toBe(-3000);
    expect(total).toBe(7000);
    expect(sum(categoryTotals.map((c) => c.total))).toBe(7000);
  });

  it("appends a category the master does not know, so nothing is lost from the sum", () => {
    const { categoryTotals, total } = report(H1_2024, [
      ["2024-02", "outsourcing", 1000],
      ["2024-02", "mystery", 500],
    ]);
    expect(categoryTotals).toHaveLength(13);
    expect(categoryTotals.at(-1)).toEqual({ code: "mystery", name: "mystery", total: 500 });
    expect(sum(categoryTotals.map((c) => c.total))).toBe(total);
  });

  it("handles a period without any expenses", () => {
    const empty = report(H1_2024, []);
    expect(empty.hasData).toBe(false);
    expect(empty.total).toBe(0);
    expect(empty.breakdown).toEqual([]);
    expect(empty.monthOverMonth.rows).toEqual([]);
    expect(empty.yearOverYear.every((m) => m.current === null && m.previous === null)).toBe(true);
    expect(empty.categoryTotals.every((c) => c.total === 0)).toBe(true);
  });

  it("reports data from the period only (not from the year before)", () => {
    expect(report(H1_2024, [["2023-02", "travel", 100]]).hasData).toBe(false);
    expect(report(H1_2024, [["2024-02", "travel", 100]]).hasData).toBe(true);
  });
});

describe("buildReport: donut breakdown", () => {
  it("is the dashboard's breakdown of the period: top five, then その他", () => {
    const entries: Entry[] = [
      ["2024-02", "outsourcing", 700],
      ["2024-02", "travel", 600],
      ["2024-02", "communication", 500],
      ["2024-02", "supplies", 400],
      ["2024-02", "meeting", 300],
      ["2024-02", "insurance", 200],
      ["2024-02", "books", 100],
    ];
    const { breakdown } = report(H1_2024, entries);
    expect(breakdown.map((b) => b.key)).toEqual(["outsourcing", "travel", "communication", "supplies", "meeting", "other"]);
    expect(breakdown.at(-1)).toMatchObject({ name: "その他", total: 300 });
    expect(sum(breakdown.map((b) => b.share ?? 0))).toBeCloseTo(1);
  });

  it("gives a refund category no share and keeps the others within 100%", () => {
    const { breakdown, total } = report(H1_2024, [
      ["2024-06", "meeting", 10000],
      ["2024-06", "supplies", -3000],
    ]);
    expect(breakdown).toEqual([
      { key: "meeting", name: "会議費", total: 10000, share: 1 },
      { key: "supplies", name: "消耗品費", total: -3000, share: null },
    ]);
    // The centre of the donut shows the net total, which includes the refund.
    expect(total).toBe(7000);
  });
});

describe("buildReport: year over year", () => {
  it("pairs each month with the same month a year earlier", () => {
    const { yearOverYear, previousYear } = report(H1_2024, [
      ["2023-01", "travel", 80000],
      ["2024-01", "travel", 90000],
    ]);
    expect(previousYear).toBe(2023);
    expect(yearOverYear.map((m) => [m.month, m.previousMonth])).toEqual([
      ["2024-01", "2023-01"],
      ["2024-02", "2023-02"],
      ["2024-03", "2023-03"],
      ["2024-04", "2023-04"],
      ["2024-05", "2023-05"],
      ["2024-06", "2023-06"],
    ]);
    expect(yearOverYear[0]).toMatchObject({ current: 90000, previous: 80000 });
  });

  it("leaves a month without last year's data empty (null), not zero", () => {
    const { yearOverYear } = report(H1_2024, [
      ["2023-01", "travel", 80000],
      ["2024-01", "travel", 90000],
      ["2024-02", "travel", 100000],
    ]);
    expect(yearOverYear[1]).toMatchObject({ month: "2024-02", current: 100000, previous: null });
  });

  it("leaves a month without this year's data empty too", () => {
    const { yearOverYear } = report(H1_2024, [
      ["2023-03", "travel", 5000],
      ["2024-01", "travel", 90000],
    ]);
    expect(yearOverYear[2]).toMatchObject({ month: "2024-03", current: null, previous: 5000 });
  });

  it("tells a month that adds up to 0 apart from a month without data", () => {
    const { yearOverYear } = report(H1_2024, [
      ["2023-03", "travel", 5000],
      ["2023-03", "supplies", -5000],
    ]);
    expect(yearOverYear[2].previous).toBe(0);
    expect(yearOverYear[3].previous).toBeNull();
  });

  it("takes the matching half of the year before", () => {
    const { yearOverYear } = report({ year: 2024, kind: "h2" }, [
      ["2023-07", "travel", 1],
      ["2023-12", "travel", 2],
      ["2023-06", "travel", 999], // first half: not compared with the second half
      ["2024-12", "travel", 3],
    ]);
    expect(yearOverYear.map((m) => m.month)).toEqual(["2024-07", "2024-08", "2024-09", "2024-10", "2024-11", "2024-12"]);
    expect(yearOverYear[0].previous).toBe(1);
    expect(yearOverYear[5]).toMatchObject({ previousMonth: "2023-12", previous: 2, current: 3 });
  });

  it("covers all twelve months for a whole year", () => {
    const { yearOverYear } = report(YEAR_2024, [["2024-12", "travel", 10]]);
    expect(yearOverYear).toHaveLength(12);
    expect(yearOverYear[11]).toMatchObject({ month: "2024-12", current: 10 });
  });

  it("has nothing to compare with at the start of the supported range", () => {
    const { yearOverYear, previousYear } = report({ year: 2000, kind: "year" }, [["2000-05", "travel", 10]]);
    expect(previousYear).toBeNull();
    expect(yearOverYear.every((m) => m.previous === null && m.previousMonth === null)).toBe(true);
    expect(yearOverYear[4].current).toBe(10);
  });

  it("agrees with the category sums, month by month", () => {
    const entries: Entry[] = [
      ["2024-01", "travel", 100],
      ["2024-01", "supplies", 250],
      ["2024-02", "meeting", 40],
    ];
    const { yearOverYear, total } = report(H1_2024, entries);
    expect(yearOverYear[0].current).toBe(350);
    expect(sum(yearOverYear.map((m) => m.current ?? 0))).toBe(total);
  });
});

describe("buildReport: month over month by category", () => {
  // The numbers of the design's report screen (6月 against 5月).
  const designMonths: Entry[] = [
    ["2024-05", "outsourcing", 48000],
    ["2024-06", "outsourcing", 62000],
    ["2024-05", "travel", 31200],
    ["2024-06", "travel", 38400],
    ["2024-05", "communication", 24600],
    ["2024-06", "communication", 24800],
    ["2024-05", "supplies", 26900],
    ["2024-06", "supplies", 21120],
    ["2024-05", "meeting", 14200],
    ["2024-06", "meeting", 18000],
  ];

  it("compares the last two months of a half-year", () => {
    const { monthOverMonth } = report(H1_2024, designMonths);
    expect(monthOverMonth.previous).toBe("2024-05");
    expect(monthOverMonth.current).toBe("2024-06");
    expect(monthOverMonth.rows.map((r) => [r.name, r.previous, r.current, r.diff])).toEqual([
      ["外注費", 48000, 62000, 14000],
      ["旅費交通費", 31200, 38400, 7200],
      ["通信費", 24600, 24800, 200],
      ["消耗品費", 26900, 21120, -5780],
      ["会議費", 14200, 18000, 3800],
    ]);
  });

  it("computes the rate against the previous month, as the design shows it", () => {
    const { monthOverMonth } = report(H1_2024, designMonths);
    expect(monthOverMonth.rows.map((r) => formatChangeAmount(r.diff, r.ratio))).toEqual([
      "＋¥14,000(＋29.2%)",
      "＋¥7,200(＋23.1%)",
      "＋¥200(＋0.8%)",
      "−¥5,780(−21.5%)",
      "＋¥3,800(＋26.8%)",
    ]);
    expect(monthOverMonth.rows.map(changeTone)).toEqual(["up", "up", "flat", "down", "up"]);
  });

  it("compares December with November for a whole year, and the same for the second half", () => {
    const entries: Entry[] = [
      ["2024-11", "travel", 100],
      ["2024-12", "travel", 150],
    ];
    for (const period of [YEAR_2024, { year: 2024, kind: "h2" } as const]) {
      const { monthOverMonth } = report(period, entries);
      expect([monthOverMonth.previous, monthOverMonth.current]).toEqual(["2024-11", "2024-12"]);
      expect(monthOverMonth.rows[0]).toMatchObject({ previous: 100, current: 150, diff: 50, ratio: 0.5 });
    }
  });

  it("ends the comparison at the latest month with data in a year still running", () => {
    const { monthOverMonth } = report(YEAR_2024, [
      ["2024-09", "travel", 100],
      ["2024-10", "travel", 130],
    ]);
    expect([monthOverMonth.previous, monthOverMonth.current]).toEqual(["2024-09", "2024-10"]);
    expect(monthOverMonth.rows[0]).toMatchObject({ previous: 100, current: 130, diff: 30 });
  });

  it("treats a category that is new this month as an increase without a rate", () => {
    const { monthOverMonth } = report(H1_2024, [["2024-06", "books", 3300]]);
    expect(monthOverMonth.rows).toEqual([
      { code: "books", name: "新聞図書費", previous: 0, current: 3300, diff: 3300, ratio: null },
    ]);
    expect(formatChangeAmount(3300, null)).toBe("＋¥3,300(—)");
    expect(changeTone(monthOverMonth.rows[0])).toBe("up");
  });

  it("treats a category that stopped as a full decrease", () => {
    const { monthOverMonth } = report(H1_2024, [
      ["2024-05", "insurance", 6480],
      ["2024-06", "travel", 100],
    ]);
    const insurance = monthOverMonth.rows.find((r) => r.code === "insurance")!;
    expect(insurance).toMatchObject({ previous: 6480, current: 0, diff: -6480, ratio: -1 });
    expect(formatChangeAmount(-6480, -1)).toBe("−¥6,480(−100.0%)");
    expect(changeTone(insurance)).toBe("down");
  });

  it("measures a change from a negative month (refund) against its size", () => {
    const { monthOverMonth } = report(H1_2024, [
      ["2024-05", "supplies", -1000],
      ["2024-06", "supplies", 1000],
    ]);
    const [row] = monthOverMonth.rows;
    expect(row).toMatchObject({ previous: -1000, current: 1000, diff: 2000, ratio: 2 });
    expect(formatChangeAmount(row.diff, row.ratio)).toBe("＋¥2,000(＋200.0%)");
  });

  it("shows an unchanged category as ±0 and flat", () => {
    const { monthOverMonth } = report(H1_2024, [
      ["2024-05", "communication", 5280],
      ["2024-06", "communication", 5280],
    ]);
    const [row] = monthOverMonth.rows;
    expect(row).toMatchObject({ diff: 0, ratio: 0 });
    expect(formatChangeAmount(row.diff, row.ratio)).toBe("±¥0(±0.0%)");
    expect(changeTone(row)).toBe("flat");
  });

  it("leaves out categories that have nothing in either month, and months outside the pair", () => {
    const { monthOverMonth } = report(H1_2024, [
      ["2024-04", "rent", 100000], // two months back: not part of the comparison
      ["2024-06", "travel", 1],
    ]);
    expect(monthOverMonth.rows.map((r) => r.code)).toEqual(["travel"]);
  });

  it("is empty when both months have no expenses", () => {
    expect(report(H1_2024, [["2024-01", "travel", 100]]).monthOverMonth.rows).toEqual([]);
  });

  it("changes add up to the change of the month total", () => {
    const { monthOverMonth, yearOverYear } = report(H1_2024, designMonths);
    const may = yearOverYear[4].current ?? 0;
    const june = yearOverYear[5].current ?? 0;
    expect(sum(monthOverMonth.rows.map((r) => r.diff))).toBe(june - may);
  });
});

describe("changeTone", () => {
  const tone = (current: number, previous: number) =>
    changeTone({ diff: current - previous, ratio: changeRatio(current, previous) });

  it("is blue for an increase and green for a decrease", () => {
    expect(tone(62000, 48000)).toBe("up");
    expect(tone(21120, 26900)).toBe("down");
  });

  it("is grey for no change", () => {
    expect(tone(100, 100)).toBe("flat");
    expect(tone(0, 0)).toBe("flat");
  });

  it("is grey for a change that rounds to under 1%, as in the design (+0.8%)", () => {
    expect(tone(24800, 24600)).toBe("flat");
    expect(tone(99200, 100000)).toBe("flat"); // −0.8%
    expect(tone(100940, 100000)).toBe("flat"); // +0.94% shows as +0.9%
  });

  it("colours a change that shows as 1.0% or more", () => {
    expect(tone(101000, 100000)).toBe("up");
    expect(tone(100960, 100000)).toBe("up"); // +0.96% shows as +1.0%
    expect(tone(99000, 100000)).toBe("down");
  });

  it("goes by direction alone when there is no previous amount", () => {
    expect(tone(500, 0)).toBe("up");
    expect(tone(-500, 0)).toBe("down");
  });
});

describe("formatChangeAmount", () => {
  it("writes the amount and the rate the way the design does", () => {
    expect(formatChangeAmount(14000, 14000 / 48000)).toBe("＋¥14,000(＋29.2%)");
    expect(formatChangeAmount(-5780, -5780 / 26900)).toBe("−¥5,780(−21.5%)");
    expect(formatChangeAmount(1234567, 0.5)).toBe("＋¥1,234,567(＋50.0%)");
    expect(formatChangeAmount(0, 0)).toBe("±¥0(±0.0%)");
    expect(formatChangeAmount(8000, null)).toBe("＋¥8,000(—)");
  });
});

/**
 * The imported sample statements: 12 monthly CSV files of 2024. The report
 * for 2024 must account for every yen in them.
 */
describe("sample statements in src/csv (2024)", () => {
  const ROOT = join(__dirname, "..", "..");

  /** `category_mappings` as seeded by the core schema migration. */
  const MAPPINGS: Record<string, string> = {
    "SaaS/ソフトウェア": "communication",
    "食費/外食": "meeting",
    "通信/公共料金": "communication",
    "クラウド/インフラ": "communication",
    "物品/EC": "supplies",
    "交通/レジャー": "travel",
    "サブスク/エンタメ": "books",
    "保険": "insurance",
  };

  const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
  const path = (month: string) => join(ROOT, "src", "csv", `2024-${month}-expense.csv`);

  /** Independent reading of the files (no importer): date, category and amount of each line. */
  const raw = MONTHS.flatMap((month) =>
    readFileSync(path(month), "utf8")
      .replace(/^﻿/, "")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => {
        const [, , category, amount] = line.split(",");
        return { month: `2024-${month}`, category, amount: Number(amount) };
      }),
  );
  const csvTotal = sum(raw.map((r) => r.amount));

  // What importStatement stores: every line, mapped to an account category.
  const entries: Entry[] = MONTHS.flatMap((month) =>
    parseCsvStatement(new Uint8Array(readFileSync(path(month)))).rows.map((row): Entry => {
      const code = MAPPINGS[row.sourceCategory ?? ""];
      if (!code) throw new Error(`unmapped category: ${row.sourceCategory}`);
      return [row.date.slice(0, 7), code, row.amountJpy];
    }),
  );

  it("uses the same master and category mapping as the migration", () => {
    const sql = readFileSync(join(ROOT, "supabase", "migrations", "20261124130438_core_schema.sql"), "utf8");
    for (const [code, name, sort] of SEED) {
      expect(sql).toMatch(new RegExp(`\\('${code}',\\s+'${name}',\\s+${sort}\\)`));
    }
    for (const [source, code] of Object.entries(MAPPINGS)) {
      expect(sql).toMatch(new RegExp(`\\('${source.replace("/", "\\/")}',\\s+'${code}'\\)`));
    }
  });

  it("has 12 files with 504 lines worth ¥2,110,187 (the numbers the checks below are held to)", () => {
    expect(raw).toHaveLength(504);
    expect(csvTotal).toBe(2110187);
    expect(entries).toHaveLength(504);
  });

  it("2024年通年: the sum of the category totals = the total = the sum of the 12 CSV files", () => {
    const report2024 = report(YEAR_2024, entries);
    expect(sum(report2024.categoryTotals.map((c) => c.total))).toBe(csvTotal);
    expect(report2024.total).toBe(csvTotal);
    expect(report2024.hasData).toBe(true);
  });

  it("2024年通年: each category matches the lines of the CSV files that map to it", () => {
    const expected = new Map<string, number>();
    for (const r of raw) {
      const code = MAPPINGS[r.category];
      expected.set(code, (expected.get(code) ?? 0) + r.amount);
    }
    const totals = Object.fromEntries(report(YEAR_2024, entries).categoryTotals.map((c) => [c.code, c.total]));
    expect(totals).toEqual(
      Object.fromEntries(MASTER.map((c) => [c.code, expected.get(c.code) ?? 0])),
    );
    // The three categories that all land in 通信費 are added together.
    expect(totals.communication).toBe(498145 + 365061 + 412612);
  });

  it("the two halves add up to the whole year", () => {
    const first = report({ year: 2024, kind: "h1" }, entries);
    const second = report({ year: 2024, kind: "h2" }, entries);
    expect(first.total + second.total).toBe(csvTotal);
    const whole = report(YEAR_2024, entries);
    for (const c of whole.categoryTotals) {
      const h1 = first.categoryTotals.find((x) => x.code === c.code)?.total ?? 0;
      const h2 = second.categoryTotals.find((x) => x.code === c.code)?.total ?? 0;
      expect(h1 + h2).toBe(c.total);
    }
  });

  it("each month of the year-over-year bars equals that file's total, with no 2023 to compare", () => {
    const { yearOverYear } = report(YEAR_2024, entries);
    expect(yearOverYear.map((m) => m.current)).toEqual(
      MONTHS.map((month) => sum(raw.filter((r) => r.month === `2024-${month}`).map((r) => r.amount))),
    );
    expect(yearOverYear.map((m) => m.current)).toEqual([
      124173, 135589, 183002, 244677, 166822, 134512, 169090, 169394, 198841, 177214, 209318, 197555,
    ]);
    expect(yearOverYear.every((m) => m.previous === null)).toBe(true);
    expect(sum(yearOverYear.map((m) => m.current ?? 0))).toBe(csvTotal);
  });

  it("2024年通年: the month-over-month table is December against November", () => {
    const { monthOverMonth } = report(YEAR_2024, entries);
    expect([monthOverMonth.previous, monthOverMonth.current]).toEqual(["2024-11", "2024-12"]);
    expect(sum(monthOverMonth.rows.map((r) => r.previous))).toBe(209318);
    expect(sum(monthOverMonth.rows.map((r) => r.current))).toBe(197555);
    expect(sum(monthOverMonth.rows.map((r) => r.diff))).toBe(197555 - 209318);
  });

  it("2024年上半期: the month-over-month table is June against May", () => {
    const { monthOverMonth } = report(H1_2024, entries);
    expect([monthOverMonth.previous, monthOverMonth.current]).toEqual(["2024-05", "2024-06"]);
    expect(sum(monthOverMonth.rows.map((r) => r.previous))).toBe(166822);
    expect(sum(monthOverMonth.rows.map((r) => r.current))).toBe(134512);
  });

  it("compares with 2023 only in the months 2023 has data for", () => {
    const withLastYear: Entry[] = [...entries, ["2023-03", "travel", 12000], ["2023-11", "supplies", 3300]];
    const { yearOverYear, total } = report(YEAR_2024, withLastYear);
    expect(yearOverYear.map((m) => m.previous)).toEqual([
      null, null, 12000, null, null, null, null, null, null, null, 3300, null,
    ]);
    // 2023 never leaks into the figures of 2024.
    expect(total).toBe(csvTotal);
  });

  it("a half-year report ignores the other half", () => {
    const first = report({ year: 2024, kind: "h1" }, entries);
    const expected = sum(raw.filter((r) => Number(r.month.slice(5)) <= 6).map((r) => r.amount));
    expect(first.total).toBe(expected);
    expect(first.total).toBe(124173 + 135589 + 183002 + 244677 + 166822 + 134512);
  });
});
