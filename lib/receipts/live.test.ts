// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { detectReceiptMediaType } from "./file";
import { mapReceipt } from "./map";

vi.mock("server-only", () => ({}));

/**
 * Reads the 10 sample receipts in src/receipts with the real Claude API and
 * checks date, store and total against values transcribed from the images.
 *
 * Calls the API (costs money), so it only runs on request:
 *   RUN_LIVE_RECEIPTS=1 ANTHROPIC_API_KEY=... npx vitest run lib/receipts/live.test.ts
 */
const LIVE = process.env.RUN_LIVE_RECEIPTS === "1";

const EXPECTED = [
  { file: "receipt_01_cafe.jpg", date: "2024-02-09", store: "青葉堂", total: 1650 },
  { file: "receipt_02_conveni.jpg", date: "2024-03-28", store: "マートエブリ", total: 1119 },
  { file: "receipt_03_taxi.jpg", date: "2024-05-14", store: "さくら交通", total: 3140 },
  { file: "receipt_04_book.jpg", date: "2024-06-22", store: "ブックスパレット", total: 7700 },
  { file: "receipt_05_hotel.jpg", date: "2024-05-04", store: "ホテルシエロ大阪", total: 13000 },
  { file: "receipt_06_denki.jpg", date: "2024-08-03", store: "テクノプラザ電器", total: 9840 },
  { file: "receipt_07_drug.jpg", date: "2024-09-17", store: "ハピネス薬局", total: 1396 },
  { file: "receipt_08_izakaya.jpg", date: "2024-10-11", store: "炎座", total: 5420 },
  { file: "receipt_09_gas.jpg", date: "2024-11-09", store: "ペトロワン", total: 5361 },
  { file: "receipt_10_super.jpg", date: "2024-12-15", store: "スーパーみどり", total: 1358 },
];

describe.skipIf(!LIVE)("receipt reading against src/receipts (live API)", () => {
  it.concurrent.each(EXPECTED)(
    "$file",
    async ({ file, date, store, total }) => {
      const { createReceiptReader, RECEIPT_MODEL } = await import("./read");
      const bytes = new Uint8Array(readFileSync(new URL(`../../src/receipts/${file}`, import.meta.url)));
      const extraction = await createReceiptReader()({ bytes, mediaType: detectReceiptMediaType(bytes, "image") });

      expect(extraction.receipts).toHaveLength(1);
      const mapped = mapReceipt(extraction.receipts[0], 0, RECEIPT_MODEL);
      if (!mapped.ok) throw new Error(mapped.reason);
      const { expense } = mapped;
      console.log(
        file,
        JSON.stringify({
          date: expense.date,
          vendor: expense.vendor,
          total: expense.amount_jpy,
          category: expense.account_category,
          invoice: expense.invoice_number,
          failedChecks: expense.receipt_data.checks.filter((check) => !check.ok).map((check) => check.detail),
          lowConfidence: Object.entries(expense.confidence)
            .filter(([, level]) => level === "low")
            .map(([field]) => field),
        }),
      );

      expect(expense.date).toBe(date);
      expect(expense.vendor).toContain(store);
      expect(expense.amount_jpy).toBe(total);
      // Correctly read sample receipts add up; a failed check here means a misread number.
      expect(expense.receipt_data.checks.filter((check) => !check.ok)).toEqual([]);
    },
    240_000,
  );
});
