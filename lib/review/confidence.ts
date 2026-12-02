import type { ConfidenceField } from "@/lib/receipts/schema";
import type { ReviewField } from "./validation";

/** `confident` = the model was sure ("✓ 確度 高"); `check` = a person should look ("要確認 ── 推定です"). */
export type FieldStatus = "confident" | "check";
export type FieldStatuses = Record<ReviewField, FieldStatus>;

/** Which of the model's per-field confidences backs each field on the form. */
export const CONFIDENCE_KEY: Record<ReviewField, ConfidenceField> = {
  date: "date",
  vendor: "store_name",
  amountJpy: "total",
  categoryId: "account_category",
  taxType: "tax_breakdown",
  invoiceNumber: "invoice_number",
};

/**
 * Status of each form field from `expenses.confidence`. Only "high" counts as
 * sure: "medium", "low", a missing key and an unreadable column all ask for a
 * check, so a gap in the data never passes for confidence.
 */
export function fieldStatuses(confidence: unknown): FieldStatuses {
  const byKey: Record<string, unknown> =
    typeof confidence === "object" && confidence !== null && !Array.isArray(confidence)
      ? (confidence as Record<string, unknown>)
      : {};
  const statuses = {} as FieldStatuses;
  for (const field of Object.keys(CONFIDENCE_KEY) as ReviewField[]) {
    statuses[field] = byKey[CONFIDENCE_KEY[field]] === "high" ? "confident" : "check";
  }
  return statuses;
}

/** Whether any field asks for a check. */
export function hasFieldToCheck(statuses: FieldStatuses): boolean {
  return Object.values(statuses).includes("check");
}
