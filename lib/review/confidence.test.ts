import { describe, expect, it } from "vitest";
import { CONFIDENCE_KEY, fieldStatuses, hasFieldToCheck } from "./confidence";

const allHigh = {
  date: "high",
  store_name: "high",
  line_items: "high",
  subtotal: "high",
  tax_breakdown: "high",
  total: "high",
  payment: "high",
  invoice_number: "high",
  account_category: "high",
};

describe("fieldStatuses", () => {
  it("maps each form field to the model's confidence for it", () => {
    expect(CONFIDENCE_KEY).toEqual({
      date: "date",
      vendor: "store_name",
      amountJpy: "total",
      categoryId: "account_category",
      taxType: "tax_breakdown",
      invoiceNumber: "invoice_number",
    });
  });

  it("calls every field confident when all are high", () => {
    const statuses = fieldStatuses(allHigh);
    expect(Object.values(statuses)).toEqual(Array(6).fill("confident"));
    expect(hasFieldToCheck(statuses)).toBe(false);
  });

  it("asks for a check on medium and low, per field", () => {
    const statuses = fieldStatuses({ ...allHigh, account_category: "medium", total: "low" });
    expect(statuses).toEqual({
      date: "confident",
      vendor: "confident",
      amountJpy: "check",
      categoryId: "check",
      taxType: "confident",
      invoiceNumber: "confident",
    });
    expect(hasFieldToCheck(statuses)).toBe(true);
  });

  it("ignores confidences of fields that are not on the form", () => {
    const statuses = fieldStatuses({ ...allHigh, line_items: "low", payment: "low", subtotal: "low" });
    expect(hasFieldToCheck(statuses)).toBe(false);
  });

  it("asks for a check on a missing key", () => {
    const rest: Record<string, unknown> = { ...allHigh };
    delete rest.invoice_number;
    expect(fieldStatuses(rest).invoiceNumber).toBe("check");
  });

  it("asks for a check on a value that is not a known level", () => {
    expect(fieldStatuses({ ...allHigh, date: "HIGH" }).date).toBe("check");
    expect(fieldStatuses({ ...allHigh, date: true }).date).toBe("check");
    expect(fieldStatuses({ ...allHigh, date: null }).date).toBe("check");
  });

  it.each([null, undefined, "high", 7, ["high"]])("asks for a check on every field when the column is %j", (value) => {
    const statuses = fieldStatuses(value);
    expect(Object.values(statuses)).toEqual(Array(6).fill("check"));
  });
});
