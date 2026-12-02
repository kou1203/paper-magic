import { describe, expect, it } from "vitest";
import { failedCheckDetails, readReceiptData } from "./receipt-data";

describe("readReceiptData", () => {
  it("reads the fields the review screen uses", () => {
    expect(
      readReceiptData({
        time: "11:42",
        needs_attention: true,
        invoice_number_as_read: "T50000120",
        index_in_file: 2,
        checks: [
          { name: "items_sum", ok: false, detail: "明細の合計 ¥1,600 ≠ 小計 ¥1,650" },
          { name: "change", ok: true, detail: "お預り − 合計 = お釣り" },
        ],
      }),
    ).toEqual({
      needs_attention: true,
      invoice_number_as_read: "T50000120",
      index_in_file: 2,
      checks: [
        { name: "items_sum", ok: false, detail: "明細の合計 ¥1,600 ≠ 小計 ¥1,650" },
        { name: "change", ok: true, detail: "お預り − 合計 = お釣り" },
      ],
    });
  });

  it.each([null, "x", 3, ["a"], true])("has nothing to report for %j", (value) => {
    expect(readReceiptData(value as never)).toEqual({
      checks: [],
      needs_attention: false,
      invoice_number_as_read: null,
      index_in_file: 0,
    });
  });

  it("drops malformed checks and bad values instead of failing", () => {
    expect(
      readReceiptData({
        needs_attention: "yes",
        invoice_number_as_read: 5,
        index_in_file: -1,
        checks: [{ name: "total" }, null, "x", { name: "total", ok: "no", detail: "d" }, { name: "date", ok: true, detail: "ok" }],
      }),
    ).toEqual({
      needs_attention: false,
      invoice_number_as_read: null,
      index_in_file: 0,
      checks: [{ name: "date", ok: true, detail: "ok" }],
    });
  });

  it("treats a fractional position as 0", () => {
    expect(readReceiptData({ index_in_file: 1.5 }).index_in_file).toBe(0);
  });

  it("treats a checks value that is not a list as empty", () => {
    expect(readReceiptData({ checks: { name: "total" } }).checks).toEqual([]);
  });
});

describe("failedCheckDetails", () => {
  it("lists only the checks that failed", () => {
    expect(
      failedCheckDetails({
        checks: [
          { name: "items_sum", ok: false, detail: "明細の合計 ¥1,600 ≠ 小計 ¥1,650" },
          { name: "date", ok: true, detail: "日付は妥当な範囲" },
          { name: "change", ok: false, detail: "お釣りが合いません" },
        ],
      }),
    ).toEqual(["明細の合計 ¥1,600 ≠ 小計 ¥1,650", "お釣りが合いません"]);
  });

  it("is empty when every check passed", () => {
    expect(failedCheckDetails({ checks: [{ name: "date", ok: true, detail: "ok" }] })).toEqual([]);
  });
});
