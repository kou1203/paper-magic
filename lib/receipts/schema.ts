import { z } from "zod";

/**
 * Account category codes (account_categories.code) the model may suggest.
 * Kept in sync with the seed in supabase/migrations/*_core_schema.sql.
 */
export const ACCOUNT_CATEGORY_CODES = [
  "outsourcing",
  "travel",
  "communication",
  "supplies",
  "meeting",
  "entertainment",
  "utilities",
  "insurance",
  "books",
  "rent",
  "fees",
  "misc",
] as const;

export const Confidence = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof Confidence>;

const yen = z.number().int();

const LineItem = z.object({
  name: z.string().describe("Item name as printed"),
  quantity: z.number().int().nullable().describe("Quantity when printed (e.g. 3 from '3 x ¥98'), else null"),
  unit_price_jpy: yen.nullable().describe("Unit price when printed, else null"),
  amount_jpy: yen.describe("Line amount in yen; negative for discounts"),
  tax_rate: z
    .enum(["10", "8", "exempt", "unknown"])
    .describe("Tax rate of the line: '8' when marked as reduced rate (e.g. *), '10' otherwise when the receipt is taxed"),
});

const TaxLine = z.object({
  rate: z.enum(["10", "8"]),
  taxable_amount_jpy: yen.describe("Amount printed next to e.g. '10%対象'"),
  tax_jpy: yen.describe("Consumption tax printed for this rate, e.g. '(内消費税)'"),
});

/** Fields whose confidence the model reports and the checks may lower. */
export const CONFIDENCE_FIELDS = [
  "date",
  "store_name",
  "line_items",
  "subtotal",
  "tax_breakdown",
  "total",
  "payment",
  "invoice_number",
  "account_category",
] as const;
export type ConfidenceField = (typeof CONFIDENCE_FIELDS)[number];

const ConfidenceByField = z.object(
  Object.fromEntries(CONFIDENCE_FIELDS.map((field) => [field, Confidence])) as Record<ConfidenceField, typeof Confidence>,
);

export const Receipt = z.object({
  date: z.string().nullable().describe("Purchase date as YYYY-MM-DD, or null if not readable"),
  time: z.string().nullable().describe("Purchase time as HH:MM, or null"),
  store_name: z.string().nullable().describe("Store or company name, including the branch if printed (e.g. '喫茶 青葉堂 台町本店')"),
  line_items: z.array(LineItem),
  subtotal_jpy: yen.nullable().describe("小計"),
  tax_included: z
    .boolean()
    .nullable()
    .describe("true when prices include tax (内税, '内消費税'), false when tax is added on top (外税), null if unclear"),
  tax_breakdown: z.array(TaxLine),
  total_jpy: yen.nullable().describe("合計 (the amount paid)"),
  payment_method: z.enum(["cash", "credit_card", "electronic_money", "qr_code", "other", "unknown"]),
  tendered_jpy: yen.nullable().describe("お預り, or null"),
  change_jpy: yen.nullable().describe("お釣り, or null"),
  invoice_number: z.string().nullable().describe("登録番号 exactly as printed (T followed by 13 digits), or null"),
  account_category: z.enum(ACCOUNT_CATEGORY_CODES).describe("Best-fitting account category for a sole proprietor's books"),
  confidence: ConfidenceByField.describe("How sure you are about each field as read from the image"),
});
export type Receipt = z.infer<typeof Receipt>;

export const ReceiptExtraction = z.object({
  receipts: z.array(Receipt).describe("One entry per receipt in the file; usually exactly one"),
  unreadable_reason: z
    .string()
    .nullable()
    .describe("When the file holds no readable receipt, why (in Japanese); otherwise null"),
});
export type ReceiptExtraction = z.infer<typeof ReceiptExtraction>;
