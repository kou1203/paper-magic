import type { Receipt } from "../schema";

const high = {
  date: "high",
  store_name: "high",
  line_items: "high",
  subtotal: "high",
  tax_breakdown: "high",
  total: "high",
  payment: "high",
  invoice_number: "high",
  account_category: "high",
} as const;

/**
 * src/receipts/receipt_01_cafe.jpg, read correctly. On the printed receipt the
 * price column is shifted one row down; these are the amounts paired back to
 * their labels.
 */
export const cafe = (): Receipt => ({
  date: "2024-02-09",
  time: "11:42",
  store_name: "喫茶 青葉堂 台町本店",
  line_items: [
    { name: "カフェラテ", quantity: null, unit_price_jpy: null, amount_jpy: 520, tax_rate: "10" },
    { name: "クロワッサンサンド", quantity: null, unit_price_jpy: null, amount_jpy: 680, tax_rate: "10" },
    { name: "本日のスープ", quantity: null, unit_price_jpy: null, amount_jpy: 450, tax_rate: "10" },
  ],
  subtotal_jpy: 1650,
  tax_included: true,
  tax_breakdown: [{ rate: "10", taxable_amount_jpy: 1650, tax_jpy: 150 }],
  total_jpy: 1650,
  payment_method: "cash",
  tendered_jpy: 2000,
  change_jpy: 350,
  invoice_number: "T5000012034871",
  account_category: "meeting",
  confidence: { ...high, line_items: "medium" },
});

/** src/receipts/receipt_10_super.jpg: mixed 10% / 8% items, shifted price column. */
export const supermarket = (): Receipt => ({
  date: "2024-12-15",
  time: "17:48",
  store_name: "スーパーみどり 台町店",
  line_items: [
    { name: "豚こま切れ 300g", quantity: null, unit_price_jpy: null, amount_jpy: 428, tax_rate: "8" },
    { name: "ほうれん草", quantity: null, unit_price_jpy: null, amount_jpy: 178, tax_rate: "8" },
    { name: "豆腐 2丁パック", quantity: null, unit_price_jpy: null, amount_jpy: 128, tax_rate: "8" },
    { name: "卵 10個入", quantity: null, unit_price_jpy: null, amount_jpy: 258, tax_rate: "8" },
    { name: "ラップ 30m", quantity: null, unit_price_jpy: null, amount_jpy: 218, tax_rate: "10" },
    { name: "アルミホイル", quantity: null, unit_price_jpy: null, amount_jpy: 148, tax_rate: "10" },
  ],
  subtotal_jpy: 1358,
  tax_included: true,
  tax_breakdown: [
    { rate: "10", taxable_amount_jpy: 366, tax_jpy: 33 },
    { rate: "8", taxable_amount_jpy: 992, tax_jpy: 73 },
  ],
  total_jpy: 1358,
  payment_method: "cash",
  tendered_jpy: 2000,
  change_jpy: 642,
  invoice_number: "T5000012089345",
  account_category: "misc",
  confidence: high,
});

/** src/receipts/receipt_07_drug.jpg: quantity × unit price lines. */
export const drugstore = (): Receipt => ({
  date: "2024-09-17",
  time: "13:04",
  store_name: "ハピネス薬局 台町店",
  line_items: [
    { name: "ウェットティッシュ 3個パック", quantity: null, unit_price_jpy: null, amount_jpy: 458, tax_rate: "10" },
    { name: "ハンドソープ詰替", quantity: null, unit_price_jpy: null, amount_jpy: 328, tax_rate: "10" },
    { name: "ミネラルウォーター 2L", quantity: 3, unit_price_jpy: 98, amount_jpy: 294, tax_rate: "8" },
    { name: "栄養ドリンク", quantity: 2, unit_price_jpy: 158, amount_jpy: 316, tax_rate: "8" },
  ],
  subtotal_jpy: 1396,
  tax_included: true,
  tax_breakdown: [
    { rate: "10", taxable_amount_jpy: 786, tax_jpy: 71 },
    { rate: "8", taxable_amount_jpy: 610, tax_jpy: 45 },
  ],
  total_jpy: 1396,
  payment_method: "cash",
  tendered_jpy: 2000,
  change_jpy: 604,
  invoice_number: "T9000056078234",
  account_category: "supplies",
  confidence: high,
});
