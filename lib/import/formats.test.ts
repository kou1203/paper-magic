import { describe, expect, it } from "vitest";
import { parseCsvStatement } from "./parse";
import { detectColumns, normaliseDate, parseDateCell, parseStatementAmount, readStatement } from "./table";

const csv = (text: string, fileName?: string) => parseCsvStatement(new TextEncoder().encode(text), { fileName });

describe("parseDateCell", () => {
  it.each([
    ["2024-06-01", "2024-06-01"],
    ["2024/6/1", "2024-06-01"],
    ["24/06/01", "2024-06-01"],
    ["24-6-1", "2024-06-01"],
    ["R6.6.1", "2024-06-01"],
    ["r6/6/1", "2024-06-01"],
    ["令和6年6月1日", "2024-06-01"],
    ["令和元年5月1日", "2019-05-01"],
    ["H30.4.1", "2018-04-01"],
    ["Ｒ６．６．１", "2024-06-01"],
  ])("reads %s as %s", (raw, iso) => {
    expect(parseDateCell(raw)).toEqual({ kind: "full", iso });
  });

  it.each([
    ["06/01", 6, 1],
    ["6/1", 6, 1],
    ["6月1日", 6, 1],
    ["２/２９", 2, 29],
  ])("reads %s as a month and day without a year", (raw, month, day) => {
    expect(parseDateCell(raw)).toEqual({ kind: "noYear", month, day });
  });

  it.each(["", "abc", "2024-13-01", "2023-02-29", "24/02/30", "13/01", "6/32", "R0.1.1", "S30.1.1", "1999-01-01", "06/01/24", "12/06/15"])(
    "rejects %j",
    (raw) => {
      expect(parseDateCell(raw)).toBeNull();
    },
  );

  it("normaliseDate gives only complete dates", () => {
    expect(normaliseDate("R6.6.1")).toBe("2024-06-01");
    expect(normaliseDate("06/01")).toBeNull();
  });
});

describe("parseStatementAmount", () => {
  it.each([
    ["1,000", 1000],
    ["¥1,000", 1000],
    ["+1,000", 1000],
    ["1000.0", 1000],
    ["1,000.00", 1000],
    ["1,000.00円", 1000],
    ["▲1,000", -1000],
    ["△1,000", -1000],
    ["▼1,000", -1000],
    ["(1,000)", -1000],
    ["（１，０００）", -1000],
    ["-1,000", -1000],
    ["▲ 1,000", -1000],
  ])("reads %s as %i", (raw, expected) => {
    expect(parseStatementAmount(raw)).toBe(expected);
  });

  it.each(["", "abc", "1000.5", "▲-1,000", "(-1,000)", "1,0,0.0.0"])("rejects %j", (raw) => {
    expect(parseStatementAmount(raw)).toBeNull();
  });
});

describe("detectColumns: header variants", () => {
  it("knows 今回ご利用金額 and ご利用日付", () => {
    expect(detectColumns(["ご利用日付", "ご利用店名", "今回ご利用金額"])).toEqual({ date: 0, description: 1, amount: 2 });
  });

  it("accepts a header that starts with a known name", () => {
    expect(detectColumns(["利用日付(カード)", "ご利用店名・商品名", "ご利用金額合計"])).toEqual({
      date: 0,
      description: 1,
      amount: 2,
    });
  });

  it("does not let a two-character name match as a prefix", () => {
    expect(detectColumns(["日付", "内容詳細", "金額"])).toBeNull();
  });

  it("finds the deposit column of a bank statement", () => {
    expect(detectColumns(["日付", "摘要", "出金", "入金", "残高"])).toEqual({ date: 0, description: 1, amount: 2, deposit: 3 });
  });
});

describe("readStatement: bank statements with money in and out", () => {
  it("counts the skipped deposits", () => {
    expect(readStatement(table()).skippedDeposits).toBe(2);
  });

  const table = () => [
    ["日付", "摘要", "出金", "入金", "残高"],
    ["2024/06/01", "家賃", "80,000", "", "420,000"],
    ["2024/06/05", "給与", "", "300,000", "720,000"],
    ["2024/06/06", "ATM", "10,000", "0", "710,000"],
    ["2024/06/07", "振込（戻り）", "0", "5,000", "715,000"],
    ["2024/06/08", "不明", "", "", "715,000"],
  ];

  it("keeps withdrawals, skips deposits silently, and reports a line with no amount at all", () => {
    const { rows, errors } = readStatement(table());
    expect(rows.map((r) => [r.description, r.amountJpy])).toEqual([
      ["家賃", 80000],
      ["ATM", 10000],
    ]);
    expect(errors).toEqual([{ line: 6, reason: "金額を読み取れません" }]);
  });

  it("does not skip a line whose deposit cell is unreadable", () => {
    const { errors } = readStatement([
      ["日付", "摘要", "出金", "入金"],
      ["2024/06/01", "A", "", "abc"],
    ]);
    expect(errors).toEqual([{ line: 2, reason: "金額を読み取れません" }]);
  });

  it("a table without a deposit column still reports an empty amount", () => {
    const { rows, errors } = readStatement([
      ["日付", "摘要", "金額"],
      ["2024/06/01", "A", ""],
    ]);
    expect(rows).toEqual([]);
    expect(errors).toEqual([{ line: 2, reason: "金額を読み取れません" }]);
  });
});

describe("readStatement: dates without a year", () => {
  const header = ["日付", "摘要", "金額"];

  it("takes the year most other lines have", () => {
    const { rows, errors } = readStatement([
      header,
      ["2024/06/01", "A", "100"],
      ["06/02", "B", "200"],
      ["2024/06/03", "C", "300"],
    ]);
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.date)).toEqual(["2024-06-01", "2024-06-02", "2024-06-03"]);
  });

  it("falls back to the year in the file name", () => {
    const { rows } = readStatement([header, ["6/1", "A", "100"]], { fileName: "card_2023-06.csv" });
    expect(rows[0].date).toBe("2023-06-01");
  });

  it("reports the line when no year can be found", () => {
    const { rows, errors } = readStatement([header, ["6/1", "A", "100"]], { fileName: "meisai.csv" });
    expect(rows).toEqual([]);
    expect(errors).toEqual([{ line: 2, reason: "日付に年がなく、補える年も見つかりません" }]);
  });

  it("moves to the next year when the months wrap from December to January", () => {
    const { rows } = readStatement([header, ["12/30", "A", "1"], ["12/31", "B", "1"], ["1/5", "C", "1"]], {
      fileName: "card_2024-12.csv",
    });
    expect(rows.map((r) => r.date)).toEqual(["2024-12-30", "2024-12-31", "2025-01-05"]);
  });

  it("moves to the previous year in a newest-first file", () => {
    const { rows } = readStatement([header, ["1/5", "C", "1"], ["12/31", "B", "1"], ["12/30", "A", "1"]], {
      fileName: "card_2025-01.csv",
    });
    expect(rows.map((r) => r.date)).toEqual(["2025-01-05", "2024-12-31", "2024-12-30"]);
  });

  it("rejects 2/29 when the year is not a leap year", () => {
    const { rows, errors } = readStatement([header, ["2023/03/01", "A", "1"], ["2/29", "B", "1"]]);
    expect(rows).toHaveLength(1);
    expect(errors).toEqual([{ line: 3, reason: "日付を読み取れません" }]);
  });
});

describe("parseCsvStatement: formats end to end", () => {
  it("reads a card statement with era dates and ▲ refunds", () => {
    const { rows, errors } = csv("ご利用日付,ご利用店名,今回ご利用金額\nR6.6.1,コンビニ,\"1,280\"\nR6.6.2,返品,▲500\n");
    expect(errors).toEqual([]);
    expect(rows.map((r) => [r.date, r.description, r.amountJpy])).toEqual([
      ["2024-06-01", "コンビニ", 1280],
      ["2024-06-02", "返品", -500],
    ]);
  });

  it("counts physical lines when a quoted cell spans several", () => {
    const { rows, errors } = csv('date,description,amount\n2024-06-01,"two\nlines",100\n2024-06-02,ok,100\nbad,row,100\n');
    expect(rows.map((r) => r.line)).toEqual([2, 4]);
    expect(errors).toEqual([{ line: 5, reason: "日付を読み取れません" }]);
  });

  it("reports an unclosed quote on its physical line", () => {
    expect(() => csv('date,description,amount\n2024-06-01,a,100\n2024-06-02,"b,100\n')).toThrow(/3行目/);
  });

  it("counts physical lines with CRLF line endings", () => {
    const { errors } = csv("date,description,amount\r\n2024-06-01,a,100\r\nbad,b,100\r\n");
    expect(errors).toEqual([{ line: 3, reason: "日付を読み取れません" }]);
  });

  it("keeps line numbers when blank lines are skipped", () => {
    const { rows } = csv("date,description,amount\n\n2024-06-01,a,100\n");
    expect(rows[0].line).toBe(3);
  });
});
