import type { ReceiptData } from "@/lib/receipts/map";
import type { Json } from "@/lib/supabase/database.types";

/** The part of `expenses.receipt_data` the review screen uses. */
export type ReviewReceiptData = Pick<
  ReceiptData,
  "checks" | "needs_attention" | "invoice_number_as_read" | "index_in_file"
>;

const EMPTY: ReviewReceiptData = { checks: [], needs_attention: false, invoice_number_as_read: null, index_in_file: 0 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads `receipt_data` defensively: it is a jsonb column, so a row written by
 * an older importer (or by hand) may lack keys. Anything unusable falls back
 * to "nothing to report" instead of breaking the screen.
 */
export function readReceiptData(value: Json | null): ReviewReceiptData {
  if (!isRecord(value)) return EMPTY;
  const checks = Array.isArray(value.checks)
    ? value.checks.filter(
        (check): check is ReceiptData["checks"][number] =>
          isRecord(check) &&
          typeof check.name === "string" &&
          typeof check.ok === "boolean" &&
          typeof check.detail === "string",
      )
    : [];
  return {
    checks,
    needs_attention: value.needs_attention === true,
    invoice_number_as_read: typeof value.invoice_number_as_read === "string" ? value.invoice_number_as_read : null,
    index_in_file:
      typeof value.index_in_file === "number" && Number.isInteger(value.index_in_file) && value.index_in_file >= 0
        ? value.index_in_file
        : 0,
  };
}

/** Explanations of the checks (検算) that failed, for the note above the form. */
export function failedCheckDetails(data: Pick<ReviewReceiptData, "checks">): string[] {
  return data.checks.filter((check) => !check.ok).map((check) => check.detail);
}
