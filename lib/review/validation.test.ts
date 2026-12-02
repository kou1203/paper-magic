import { describe, expect, it } from "vitest";
import { MAX_AMOUNT_JPY } from "@/lib/expenses/validation";
import { parseReviewInput, readReviewValues } from "./validation";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const valid = {
  date: "2026-06-24",
  vendor: "スターバックス 渋谷店",
  amountJpy: "¥1,280",
  categoryId: "5",
  taxType: "standard_10",
  invoiceNumber: "T1234567890123",
};

describe("parseReviewInput", () => {
  it("normalises a valid form", () => {
    expect(parseReviewInput(form(valid))).toEqual({
      ok: true,
      data: {
        date: "2026-06-24",
        vendor: "スターバックス 渋谷店",
        amountJpy: 1280,
        categoryId: 5,
        taxType: "standard_10",
        invoiceNumber: "T1234567890123",
      },
    });
  });

  it("turns empty optional fields into null", () => {
    const result = parseReviewInput(form({ ...valid, vendor: "  ", taxType: "", invoiceNumber: "" }));
    expect(result.ok && [result.data.vendor, result.data.taxType, result.data.invoiceNumber]).toEqual([null, null, null]);
  });

  it("accepts the amount the way it is shown and the ways people type it", () => {
    for (const [raw, expected] of [
      ["1280", 1280],
      ["1,280", 1280],
      ["¥1,280", 1280],
      ["１２８０円", 1280],
    ] as const) {
      const result = parseReviewInput(form({ ...valid, amountJpy: raw }));
      expect(result.ok && result.data.amountJpy).toBe(expected);
    }
  });

  it("corrects the 登録番号 as printed on a receipt", () => {
    for (const raw of ["T1234567890123", "t1234567890123", "Ｔ１２３４５６７８９０１２３", "T-1234-5678-9012-3", " T 1234567890123 "]) {
      const result = parseReviewInput(form({ ...valid, invoiceNumber: raw }));
      expect(result.ok && result.data.invoiceNumber).toBe("T1234567890123");
    }
  });

  it.each([
    ["a date in the wrong format", { date: "2026/06/24" }, "date", "YYYY-MM-DD"],
    ["a date that does not exist", { date: "2026-02-30" }, "date", "存在しない日付"],
    ["a month that does not exist", { date: "2026-13-01" }, "date", "存在しない日付"],
    ["an empty date", { date: "" }, "date", "YYYY-MM-DD"],
    ["a date before 2000", { date: "1999-12-31" }, "date", "2000年〜2099年"],
    ["a date after 2099", { date: "2100-01-01" }, "date", "2000年〜2099年"],
    ["a negative amount", { amountJpy: "-500" }, "amountJpy", "1円以上"],
    ["a negative amount written with the minus sign", { amountJpy: "−¥500" }, "amountJpy", "1円以上"],
    ["a zero amount", { amountJpy: "0" }, "amountJpy", "0円"],
    ["an empty amount", { amountJpy: "" }, "amountJpy", "整数"],
    ["a decimal amount", { amountJpy: "12.5" }, "amountJpy", "整数"],
    ["a non-numeric amount", { amountJpy: "abc" }, "amountJpy", "整数"],
    ["an amount above the limit", { amountJpy: String(MAX_AMOUNT_JPY + 1) }, "amountJpy", "大きすぎ"],
    ["a category that is not a number", { categoryId: "meeting" }, "categoryId", "勘定科目"],
    ["a category with a fraction", { categoryId: "5.5" }, "categoryId", "勘定科目"],
    ["a category of zero", { categoryId: "0" }, "categoryId", "勘定科目"],
    ["a negative category", { categoryId: "-3" }, "categoryId", "勘定科目"],
    ["no category", { categoryId: "" }, "categoryId", "勘定科目"],
    ["an unknown tax type", { taxType: "standard_15" }, "taxType", "税区分"],
    ["a 登録番号 with 12 digits", { invoiceNumber: "T123456789012" }, "invoiceNumber", "T と13桁"],
    ["a 登録番号 with 14 digits", { invoiceNumber: "T12345678901234" }, "invoiceNumber", "T と13桁"],
    ["a 登録番号 without the T", { invoiceNumber: "1234567890123" }, "invoiceNumber", "T と13桁"],
    ["a 登録番号 with letters", { invoiceNumber: "T12345678901AB" }, "invoiceNumber", "T と13桁"],
    ["a vendor over 200 characters", { vendor: "あ".repeat(201) }, "vendor", "200文字"],
  ])("rejects %s", (_name, override, field, message) => {
    const result = parseReviewInput(form({ ...valid, ...override }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fieldErrors[field as keyof typeof result.fieldErrors]).toContain(message);
    }
  });

  it("accepts the boundary values", () => {
    for (const override of [
      { date: "2000-01-01" },
      { date: "2099-12-31" },
      { date: "2024-02-29" },
      { amountJpy: "1" },
      { amountJpy: String(MAX_AMOUNT_JPY) },
      { vendor: "あ".repeat(200) },
    ]) {
      expect(parseReviewInput(form({ ...valid, ...override })).ok).toBe(true);
    }
  });

  it("rejects a leap day in a year that is not a leap year", () => {
    expect(parseReviewInput(form({ ...valid, date: "2026-02-29" })).ok).toBe(false);
  });

  it("reports every invalid field at once, one message each", () => {
    const result = parseReviewInput(
      form({ date: "2026-02-30", vendor: valid.vendor, amountJpy: "-1", categoryId: "x", taxType: "none", invoiceNumber: "T1" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.fieldErrors).sort()).toEqual(["amountJpy", "categoryId", "date", "invoiceNumber", "taxType"]);
    }
  });

  it("treats a missing field like an empty one", () => {
    const result = parseReviewInput(new FormData());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fieldErrors.date).toBeDefined();
      expect(result.fieldErrors.amountJpy).toBeDefined();
      expect(result.fieldErrors.categoryId).toBeDefined();
      // vendor, tax type and 登録番号 are optional.
      expect(result.fieldErrors.vendor).toBeUndefined();
      expect(result.fieldErrors.taxType).toBeUndefined();
      expect(result.fieldErrors.invoiceNumber).toBeUndefined();
    }
  });

  it("ignores fields the form does not have (the 摘要 stays as read)", () => {
    const result = parseReviewInput(form({ ...valid, description: "x", userId: "someone-else", status: "confirmed" }));
    expect(result.ok && Object.keys(result.data).sort()).toEqual([
      "amountJpy",
      "categoryId",
      "date",
      "invoiceNumber",
      "taxType",
      "vendor",
    ]);
  });
});

describe("readReviewValues", () => {
  it("returns what was typed, as text, with '' for anything missing or not text", () => {
    const data = form({ date: "2026-02-30", amountJpy: "-5" });
    data.set("vendor", new File(["x"], "x.txt"));
    expect(readReviewValues(data)).toEqual({
      date: "2026-02-30",
      vendor: "",
      amountJpy: "-5",
      categoryId: "",
      taxType: "",
      invoiceNumber: "",
    });
  });
});
