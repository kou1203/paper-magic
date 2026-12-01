import { MAX_AMOUNT_JPY } from "@/lib/expenses/validation";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { Receipt } from "./schema";
import { isValidDate, normaliseInvoiceNumber, verifyReceipt, type Check } from "./verify";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

type TaxType = Database["public"]["Enums"]["tax_type"];

/** What the review screen (KO-13) reads from expenses.receipt_data. */
export type ReceiptData = {
  time: string | null;
  store_name: string | null;
  line_items: Receipt["line_items"];
  subtotal_jpy: number | null;
  tax_included: boolean | null;
  tax_breakdown: Receipt["tax_breakdown"];
  payment_method: Receipt["payment_method"];
  tendered_jpy: number | null;
  change_jpy: number | null;
  /** The 登録番号 as read, even when it is not a valid T + 13 digits (then invoice_number stays null). */
  invoice_number_as_read: string | null;
  checks: Check[];
  needs_attention: boolean;
  /** Position of this receipt within the file (a PDF can hold several). */
  index_in_file: number;
  model: string;
};

export type ReceiptExpense = {
  date: string;
  vendor: string | null;
  description: string;
  amount_jpy: number;
  account_category: Receipt["account_category"];
  tax_type: TaxType | null;
  invoice_number: string | null;
  confidence: Record<string, string>;
  receipt_data: ReceiptData;
};

export type MappedReceipt = { ok: true; expense: ReceiptExpense } | { ok: false; reason: string };

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** "クロワッサンサンド 他2点" from the line items; the store name when there are none. */
function describe(receipt: Receipt): string {
  const names = receipt.line_items.map((item) => item.name.trim()).filter(Boolean);
  if (names.length === 0) return receipt.store_name?.trim() ?? "";
  return names.length === 1 ? names[0] : `${names[0]} 他${names.length - 1}点`;
}

/** One rate for the whole receipt, or null when it mixes rates or none is known. */
function taxTypeOf(receipt: Receipt): TaxType | null {
  const rates = new Set<string>(receipt.tax_breakdown.map((line) => line.rate));
  if (rates.size === 0) for (const item of receipt.line_items) if (item.tax_rate !== "unknown") rates.add(item.tax_rate);
  if (rates.size !== 1) return null;
  const [rate] = rates;
  return rate === "10" ? "standard_10" : rate === "8" ? "reduced_8" : "exempt";
}

/**
 * Turns one receipt read by the model into the values for an `expenses` row.
 * The date and total are required (the row cannot exist without them);
 * everything else is kept, with the arithmetic checks, for the person who
 * reviews it.
 */
export function mapReceipt(receipt: Receipt, indexInFile: number, model: string): MappedReceipt {
  if (!isValidDate(receipt.date)) return { ok: false, reason: "日付を読み取れませんでした" };
  if (receipt.total_jpy === null) return { ok: false, reason: "合計金額を読み取れませんでした" };
  if (receipt.total_jpy === 0) return { ok: false, reason: "合計金額が0円です" };
  // Same bound as manual entry; also keeps the value inside the integer column.
  if (Math.abs(receipt.total_jpy) > MAX_AMOUNT_JPY) return { ok: false, reason: "合計金額が大きすぎます" };

  const verification = verifyReceipt(receipt);
  const store = receipt.store_name?.trim() || null;

  return {
    ok: true,
    expense: {
      date: receipt.date,
      vendor: store ? truncate(store, 200) : null,
      description: truncate(describe(receipt), 500),
      amount_jpy: receipt.total_jpy,
      account_category: receipt.account_category,
      tax_type: taxTypeOf(receipt),
      invoice_number: receipt.invoice_number === null ? null : normaliseInvoiceNumber(receipt.invoice_number),
      confidence: verification.confidence,
      receipt_data: {
        time: receipt.time !== null && TIME.test(receipt.time) ? receipt.time : null,
        store_name: store,
        line_items: receipt.line_items,
        subtotal_jpy: receipt.subtotal_jpy,
        tax_included: receipt.tax_included,
        tax_breakdown: receipt.tax_breakdown,
        payment_method: receipt.payment_method,
        tendered_jpy: receipt.tendered_jpy,
        change_jpy: receipt.change_jpy,
        invoice_number_as_read: receipt.invoice_number,
        checks: verification.checks,
        needs_attention: verification.needsAttention,
        index_in_file: indexInFile,
        model,
      },
    },
  };
}

/** ReceiptData as the JSON column type. */
export const asJson = (data: ReceiptData | Record<string, string>) => data as unknown as Json;
