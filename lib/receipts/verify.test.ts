import { describe, expect, it } from "vitest";
import { cafe, drugstore, supermarket } from "./__fixtures__/receipts";
import { mapReceipt } from "./map";
import { isValidDate, normaliseInvoiceNumber, verifyReceipt } from "./verify";

const failed = (receipt: ReturnType<typeof cafe>) =>
  verifyReceipt(receipt)
    .checks.filter((check) => !check.ok)
    .map((check) => check.name);

describe("verifyReceipt (検算)", () => {
  it("passes every check on correctly read receipts", () => {
    for (const receipt of [cafe(), supermarket(), drugstore()]) {
      const result = verifyReceipt(receipt);
      expect(result.checks.every((check) => check.ok)).toBe(true);
      expect(result.checks.map((check) => check.name)).toEqual(
        expect.arrayContaining(["items_sum", "total", "tax_breakdown", "change"]),
      );
    }
    expect(verifyReceipt(drugstore()).checks.map((check) => check.name)).toContain("line_amounts");
    expect(verifyReceipt(supermarket()).needsAttention).toBe(false);
  });

  it("flags a misread line amount (e.g. the shifted column paired wrongly)", () => {
    const receipt = cafe();
    // Labels paired with the amount on their own row: the first item gets nothing, the rest shift up.
    receipt.line_items = [
      { ...receipt.line_items[0], amount_jpy: 0 },
      { ...receipt.line_items[1], amount_jpy: 520 },
      { ...receipt.line_items[2], amount_jpy: 680 },
    ];
    const result = verifyReceipt(receipt);
    expect(failed(receipt)).toEqual(["items_sum"]);
    expect(result.confidence.line_items).toBe("low");
    expect(result.confidence.subtotal).toBe("low");
    expect(result.confidence.total).toBe("high");
    expect(result.needsAttention).toBe(true);
    expect(result.checks.find((check) => check.name === "items_sum")!.detail).toBe("明細の合計 ¥1,200 ≠ 小計 ¥1,650");
  });

  it("flags a total that does not match the subtotal, and wrong change", () => {
    const receipt = cafe();
    receipt.total_jpy = 1560;
    expect(failed(receipt)).toEqual(["total", "tax_breakdown", "change"]);
    expect(verifyReceipt(receipt).confidence.total).toBe("low");

    const change = cafe();
    change.change_jpy = 450;
    expect(failed(change)).toEqual(["change"]);
    expect(verifyReceipt(change).confidence.payment).toBe("low");
  });

  it("flags tax that does not fit its taxable amount, allowing ¥1 rounding either way", () => {
    const receipt = supermarket();
    receipt.tax_breakdown[1].tax_jpy = 74; // exact 73.48: 73 or 74 both pass
    expect(failed(receipt)).toEqual([]);
    receipt.tax_breakdown[1].tax_jpy = 80;
    expect(failed(receipt)).toEqual(["tax_breakdown"]);
  });

  it("flags quantity × unit price that does not match the line amount", () => {
    const receipt = drugstore();
    receipt.line_items[2].unit_price_jpy = 89;
    expect(failed(receipt)).toEqual(["line_amounts"]);
  });

  it("checks tax-exclusive receipts against subtotal + tax", () => {
    const receipt = cafe();
    receipt.line_items = [{ name: "部品", quantity: null, unit_price_jpy: null, amount_jpy: 1000, tax_rate: "10" }];
    receipt.subtotal_jpy = 1000;
    receipt.tax_included = false;
    receipt.tax_breakdown = [{ rate: "10", taxable_amount_jpy: 1000, tax_jpy: 100 }];
    receipt.total_jpy = 1100;
    receipt.tendered_jpy = 1100;
    receipt.change_jpy = 0;
    expect(failed(receipt)).toEqual([]);
    receipt.total_jpy = 1000;
    expect(failed(receipt)).toContain("total");
  });

  it("skips checks whose numbers are not printed, and lowers missing or malformed fields", () => {
    const receipt = cafe();
    receipt.tendered_jpy = null;
    receipt.change_jpy = null;
    receipt.date = "2024-02-30";
    receipt.invoice_number = "T50000120348";
    const result = verifyReceipt(receipt);
    expect(result.checks.map((check) => check.name)).not.toContain("change");
    expect(result.confidence.date).toBe("low");
    expect(result.confidence.invoice_number).toBe("low");
    expect(result.needsAttention).toBe(true);
  });

  it("validates calendar dates", () => {
    expect(isValidDate("2024-02-29")).toBe(true);
    expect(isValidDate("2023-02-29")).toBe(false);
    expect(isValidDate("2024/02/09")).toBe(false);
    expect(isValidDate(null)).toBe(false);
  });

  it("flags totals that are negative or implausibly large", () => {
    const refund = cafe();
    refund.line_items = [{ name: "返品", quantity: null, unit_price_jpy: null, amount_jpy: -1650, tax_rate: "10" }];
    refund.subtotal_jpy = -1650;
    refund.total_jpy = -1650;
    refund.tax_breakdown = [];
    refund.tendered_jpy = null;
    refund.change_jpy = null;
    expect(failed(refund)).toEqual(["amount"]);
    expect(verifyReceipt(refund).confidence.total).toBe("low");

    const huge = cafe();
    huge.line_items = [{ name: "x", quantity: null, unit_price_jpy: null, amount_jpy: 16_500_000, tax_rate: "10" }];
    huge.subtotal_jpy = huge.total_jpy = 16_500_000;
    huge.tax_breakdown = [];
    huge.tendered_jpy = huge.change_jpy = null;
    expect(failed(huge)).toEqual(["amount"]);
  });

  it("flags dates in the future or before 2000 (a misread year or era)", () => {
    const today = new Date("2026-12-01T00:00:00Z");
    const future = verifyReceipt({ ...cafe(), date: "2027-01-05" }, today);
    expect(future.checks.find((check) => check.name === "date")).toMatchObject({ ok: false });
    expect(future.confidence.date).toBe("low");
    expect(verifyReceipt({ ...cafe(), date: "1994-02-09" }, today).confidence.date).toBe("low");
    expect(verifyReceipt(cafe(), today).confidence.date).toBe("high");
    // 08:30 in Japan is still the previous day in UTC: a receipt from today is not "future".
    const earlyMorningJst = new Date("2026-12-01T23:30:00Z"); // 2026-12-02 08:30 JST
    expect(verifyReceipt({ ...cafe(), date: "2026-12-02" }, earlyMorningJst).confidence.date).toBe("high");
  });

  it("works out tax-exclusive receipts when the model could not tell", () => {
    const receipt = cafe();
    receipt.line_items = [{ name: "部品", quantity: null, unit_price_jpy: null, amount_jpy: 1000, tax_rate: "10" }];
    receipt.subtotal_jpy = 1000;
    receipt.tax_included = null;
    receipt.tax_breakdown = [{ rate: "10", taxable_amount_jpy: 1000, tax_jpy: 100 }];
    receipt.total_jpy = 1100;
    receipt.tendered_jpy = 1100;
    receipt.change_jpy = 0;
    expect(failed(receipt)).toEqual([]);
  });

  it("accepts registration numbers printed with full-width characters, spaces or hyphens", () => {
    expect(normaliseInvoiceNumber("Ｔ５０００ ０１２０-３４８７１")).toBe("T5000012034871");
    expect(normaliseInvoiceNumber("t5000012034871")).toBe("T5000012034871");
    expect(normaliseInvoiceNumber("T500001203487")).toBeNull();
    expect(verifyReceipt({ ...cafe(), invoice_number: "Ｔ５０００ ０１２０-３４８７１" }).confidence.invoice_number).toBe("high");
  });
});

describe("mapReceipt", () => {
  it("builds a pending expense from a receipt", () => {
    const mapped = mapReceipt(cafe(), 0, "claude-opus-5-5");
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.expense).toMatchObject({
      date: "2024-02-09",
      vendor: "喫茶 青葉堂 台町本店",
      description: "カフェラテ 他2点",
      amount_jpy: 1650,
      account_category: "meeting",
      tax_type: "standard_10",
      invoice_number: "T5000012034871",
    });
    // Every check passes and nothing is low: no special attention needed, though it still awaits review.
    expect(mapped.expense.receipt_data).toMatchObject({ subtotal_jpy: 1650, change_jpy: 350, needs_attention: false });
    // The model was only medium-sure about the shifted line items: the review screen can still show that.
    expect(mapped.expense.confidence.line_items).toBe("medium");
  });

  it("leaves tax_type empty for mixed rates and keeps an invalid invoice number only as read", () => {
    const receipt = supermarket();
    receipt.invoice_number = "T 5000 0120 89345";
    const mapped = mapReceipt(receipt, 1, "m");
    if (!mapped.ok) throw new Error("expected ok");
    expect(mapped.expense.tax_type).toBeNull();
    expect(mapped.expense.invoice_number).toBe("T5000012089345"); // spaces removed
    receipt.invoice_number = "T500001208934";
    const short = mapReceipt(receipt, 1, "m");
    if (!short.ok) throw new Error("expected ok");
    expect(short.expense.invoice_number).toBeNull();
    expect(short.expense.receipt_data.invoice_number_as_read).toBe("T500001208934");
    expect(short.expense.receipt_data.index_in_file).toBe(1);
  });

  it("refuses receipts without a readable date or total", () => {
    expect(mapReceipt({ ...cafe(), date: null }, 0, "m")).toEqual({ ok: false, reason: "日付を読み取れませんでした" });
    expect(mapReceipt({ ...cafe(), total_jpy: null }, 0, "m")).toEqual({ ok: false, reason: "合計金額を読み取れませんでした" });
  });
});
