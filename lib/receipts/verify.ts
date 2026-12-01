import type { Confidence, ConfidenceField, Receipt } from "./schema";

export type CheckName = "line_amounts" | "items_sum" | "total" | "tax_breakdown" | "change";

export type Check = {
  name: CheckName;
  ok: boolean;
  /** Japanese explanation for the review screen, e.g. "明細の合計 ¥1,600 ≠ 小計 ¥1,650". */
  detail: string;
};

export type Verification = {
  checks: Check[];
  /** The model's confidence, lowered to "low" for fields involved in a failed check or missing. */
  confidence: Record<ConfidenceField, Confidence>;
  /** Whether a person should look closely (a check failed or a field is low). */
  needsAttention: boolean;
};

export const INVOICE_NUMBER = /^T\d{13}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** A real calendar date in YYYY-MM-DD form. */
export function isValidDate(value: string | null): value is string {
  const m = value && DATE.exec(value);
  if (!m) return false;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toISOString().slice(0, 10) === value;
}

/**
 * Tax printed for one rate is plausible: within ¥1 of the exact amount, since
 * stores round up, down or to nearest.
 */
function taxPlausible(taxable: number, tax: number, rate: number, included: boolean): boolean {
  const exact = included ? (taxable * rate) / (100 + rate) : (taxable * rate) / 100;
  return Math.abs(exact - tax) <= 1;
}

/**
 * Cross-checks the numbers read from a receipt (検算):
 * - line amounts = quantity × unit price, where both are printed
 * - sum of line amounts = 小計
 * - 合計 = 小計 (tax included) or 小計 + tax (tax added)
 * - tax per rate is consistent with its taxable amount, and the taxable amounts add up
 * - お預り − 合計 = お釣り
 *
 * Fields in a failed check drop to "low" confidence, so the review screen marks them 要確認.
 */
export function verifyReceipt(receipt: Receipt): Verification {
  const checks: Check[] = [];
  const confidence = { ...receipt.confidence };
  const lower = (...fields: ConfidenceField[]) => {
    for (const field of fields) confidence[field] = "low";
  };
  const add = (name: CheckName, ok: boolean, detail: string, fields: ConfidenceField[]) => {
    checks.push({ name, ok, detail });
    if (!ok) lower(...fields);
  };

  const items = receipt.line_items;
  const { subtotal_jpy: subtotal, total_jpy: total, tax_included: included } = receipt;

  const priced = items.filter((item) => item.quantity !== null && item.unit_price_jpy !== null);
  if (priced.length > 0) {
    const wrong = priced.filter((item) => item.quantity! * item.unit_price_jpy! !== item.amount_jpy);
    add(
      "line_amounts",
      wrong.length === 0,
      wrong.length === 0
        ? "数量 × 単価 = 金額"
        : `数量 × 単価と金額が合いません: ${wrong.map((item) => item.name).join("、")}`,
      ["line_items"],
    );
  }

  if (items.length > 0 && subtotal !== null) {
    const itemsTotal = sum(items.map((item) => item.amount_jpy));
    add(
      "items_sum",
      itemsTotal === subtotal,
      itemsTotal === subtotal ? `明細の合計 = 小計 ${yen(subtotal)}` : `明細の合計 ${yen(itemsTotal)} ≠ 小計 ${yen(subtotal)}`,
      ["line_items", "subtotal"],
    );
  }

  const taxTotal = sum(receipt.tax_breakdown.map((line) => line.tax_jpy));
  if (subtotal !== null && total !== null) {
    const inclusiveOk = subtotal === total;
    const exclusiveOk = subtotal + taxTotal === total;
    const ok = included === true ? inclusiveOk : included === false ? exclusiveOk : inclusiveOk || exclusiveOk;
    const expected = included === false ? `小計 ${yen(subtotal)} + 消費税 ${yen(taxTotal)}` : `小計 ${yen(subtotal)}`;
    add("total", ok, ok ? `合計 ${yen(total)} = ${expected}` : `合計 ${yen(total)} ≠ ${expected}`, ["subtotal", "total"]);
  }

  if (receipt.tax_breakdown.length > 0) {
    const isIncluded = included !== false;
    const implausible = receipt.tax_breakdown.filter(
      (line) => !taxPlausible(line.taxable_amount_jpy, line.tax_jpy, Number(line.rate), isIncluded),
    );
    const taxable = sum(receipt.tax_breakdown.map((line) => line.taxable_amount_jpy));
    // Taxable amounts cover the whole bill: the total when tax is included, the subtotal when added.
    const base = isIncluded ? total : subtotal;
    const coversBill = base === null || taxable === base;
    const ok = implausible.length === 0 && coversBill;
    const problems = [
      ...implausible.map((line) => `${line.rate}%対象 ${yen(line.taxable_amount_jpy)} の消費税 ${yen(line.tax_jpy)} が合いません`),
      ...(coversBill ? [] : [`税率ごとの対象額の合計 ${yen(taxable)} ≠ ${isIncluded ? "合計" : "小計"} ${yen(base!)}`]),
    ];
    add("tax_breakdown", ok, ok ? "税率ごとの対象額と消費税が一致" : problems.join("。"), ["tax_breakdown"]);
  }

  if (receipt.tendered_jpy !== null && receipt.change_jpy !== null && total !== null) {
    const ok = receipt.tendered_jpy - total === receipt.change_jpy;
    add(
      "change",
      ok,
      ok
        ? `お預り ${yen(receipt.tendered_jpy)} − 合計 = お釣り ${yen(receipt.change_jpy)}`
        : `お預り ${yen(receipt.tendered_jpy)} − 合計 ${yen(total)} ≠ お釣り ${yen(receipt.change_jpy)}`,
      ["payment", "total"],
    );
  }

  // Values that are missing or malformed cannot be relied on, whatever the model said.
  if (!isValidDate(receipt.date)) lower("date");
  if (!receipt.store_name?.trim()) lower("store_name");
  if (total === null) lower("total");
  if (receipt.invoice_number !== null && !INVOICE_NUMBER.test(receipt.invoice_number)) lower("invoice_number");

  const needsAttention = checks.some((check) => !check.ok) || Object.values(confidence).includes("low");
  return { checks, confidence, needsAttention };
}
