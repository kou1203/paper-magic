import { z } from "zod";
import { expenseInputSchema } from "@/lib/expenses/validation";
import { normaliseInvoiceNumber } from "@/lib/receipts/verify";

/** Fields on the review form, in on-screen order. */
export const REVIEW_FIELDS = ["date", "vendor", "amountJpy", "categoryId", "taxType", "invoiceNumber"] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];

/** 登録番号 is optional; when given it must be T + 13 digits (full-width and hyphens are tolerated). */
const invoiceNumber = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === "") return null;
    const normalised = normaliseInvoiceNumber(value);
    if (normalised === null) {
      ctx.addIssue({ code: "custom", message: "登録番号は T と13桁の数字で入力してください" });
      return z.NEVER;
    }
    return normalised;
  });

const CATEGORY_MESSAGE = "勘定科目を選択してください";

/**
 * The same rules as typing an expense in by hand (date, amount, vendor and tax
 * type come from `expenseInputSchema`), with differences for a receipt: the
 * amount must be positive (a receipt is a payment, not a refund), the 登録番号
 * can be corrected, and every way a category can be wrong gets the same Japanese
 * message (the shared rule only words the "not positive" case). 摘要 is not on
 * this form, so it keeps what was read.
 */
export const reviewInputSchema = expenseInputSchema.pick({ date: true, vendor: true, taxType: true }).extend({
  amountJpy: expenseInputSchema.shape.amountJpy.refine((n) => n > 0, "金額は1円以上で入力してください"),
  categoryId: z.coerce.number({ error: CATEGORY_MESSAGE }).int(CATEGORY_MESSAGE).positive(CATEGORY_MESSAGE),
  invoiceNumber,
});

export type ReviewInput = z.infer<typeof reviewInputSchema>;
export type ReviewFieldErrors = Partial<Record<ReviewField, string>>;
/** What was typed into each field, as text. */
export type ReviewValues = Record<ReviewField, string>;

export type ReviewInputResult =
  | { ok: true; data: ReviewInput }
  | { ok: false; fieldErrors: ReviewFieldErrors };

/** The submitted text of every field ("" when missing), to show again after an error. */
export function readReviewValues(formData: FormData): ReviewValues {
  const values = {} as ReviewValues;
  for (const field of REVIEW_FIELDS) {
    const value = formData.get(field);
    values[field] = typeof value === "string" ? value : "";
  }
  return values;
}

/** Validates the review form. Only the first problem of each field is reported. */
export function parseReviewInput(formData: FormData): ReviewInputResult {
  const parsed = reviewInputSchema.safeParse(readReviewValues(formData));
  if (parsed.success) return { ok: true, data: parsed.data };

  const fieldErrors: ReviewFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0] as ReviewField;
    fieldErrors[field] ??= issue.message;
  }
  return { ok: false, fieldErrors };
}
