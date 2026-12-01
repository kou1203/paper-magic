import { describe, expect, it, vi } from "vitest";
import { cafe, supermarket } from "./__fixtures__/receipts";
import type { ReceiptExtraction } from "./schema";

vi.mock("server-only", () => ({}));

const { importReceipt } = await import("./import");
const { ReceiptReadUnavailableError } = await import("./read");

type Result = { data?: unknown; error?: { message: string } | null };

const CATEGORIES = [
  { id: 5, code: "meeting" },
  { id: 12, code: "misc" },
  { id: 2, code: "travel" },
];

/** Minimal Supabase stand-in: records writes; `existingKeys` simulates expenses already saved. */
function fakeSupabase(bytes: Uint8Array, options: { existingKeys?: string[]; failInsert?: boolean } = {}) {
  const existing = new Set(options.existingKeys ?? []);
  const calls = { upserts: [] as Record<string, unknown>[][], uploadUpdates: [] as Record<string, unknown>[] };

  const builder = (table: string) => {
    let op: "select" | "update" | "upsert" = "select";
    let payload: unknown;
    const chain: Record<string, unknown> = {};
    for (const m of ["eq", "is", "in", "single"]) chain[m] = () => chain;
    chain.select = () => chain;
    chain.update = (values: unknown) => ((op = "update"), (payload = values), chain);
    chain.upsert = (rows: unknown) => ((op = "upsert"), (payload = rows), chain);
    chain.then = (resolve: (r: Result) => void) => {
      if (table === "account_categories") return resolve({ data: CATEGORIES, error: null });
      if (table === "expenses" && op === "upsert") {
        const rows = payload as Record<string, unknown>[];
        calls.upserts.push(rows);
        if (options.failInsert) return resolve({ data: null, error: { message: "boom" } });
        const fresh = rows.filter((row) => !existing.has(row.dedupe_key as string));
        return resolve({ data: fresh.map((_, i) => ({ id: `e${i}` })), error: null });
      }
      if (table === "uploads" && op === "update") {
        calls.uploadUpdates.push(payload as Record<string, unknown>);
        return resolve({ error: null });
      }
      return resolve({ data: null, error: null });
    };
    return chain;
  };

  const client = {
    from: builder,
    storage: { from: () => ({ download: async () => ({ data: new Blob([new Uint8Array(bytes)]), error: null }) }) },
  };
  return { client: client as never, calls };
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

const upload = (bytes: Uint8Array, kind: "image" | "pdf" = "image") => ({
  id: "u1",
  user_id: "user-1",
  kind,
  storage_path: `user-1/u1/original.${kind === "pdf" ? "pdf" : "jpg"}`,
  file_name: "receipt.jpg",
  byte_size: bytes.byteLength,
});

const MODEL = "claude-opus-5-5";
const reader = (extraction: ReceiptExtraction, model = MODEL) => vi.fn(async () => ({ extraction, model }));

describe("importReceipt", () => {
  it("saves one pending_review expense per receipt and marks the upload needs_review", async () => {
    const { client, calls } = fakeSupabase(JPEG);
    const read = reader({ receipts: [cafe()], unreadable_reason: null });

    await importReceipt(client, upload(JPEG), read);

    expect(read).toHaveBeenCalledWith({ bytes: JPEG, mediaType: "image/jpeg" });
    const [row] = calls.upserts[0];
    expect(row).toMatchObject({
      user_id: "user-1",
      upload_id: "u1",
      date: "2024-02-09",
      vendor: "喫茶 青葉堂 台町本店",
      amount_jpy: 1650,
      category_id: 5,
      source: "receipt",
      status: "pending_review",
      tax_type: "standard_10",
      invoice_number: "T5000012034871",
    });
    expect(row.dedupe_key).toMatch(/^rcpt:[0-9a-f]{64}:0$/);
    expect(row.receipt_data).toMatchObject({ tendered_jpy: 2000, change_jpy: 350, needs_attention: false, model: MODEL });
    expect(calls.uploadUpdates).toEqual([{ status: "needs_review", row_count: 1, skipped_count: 0, error_message: null }]);
  });

  it("adds nothing when the same file is uploaded again", async () => {
    const first = fakeSupabase(JPEG);
    await importReceipt(first.client, upload(JPEG), reader({ receipts: [cafe()], unreadable_reason: null }));
    const key = first.calls.upserts[0][0].dedupe_key as string;

    const again = fakeSupabase(JPEG, { existingKeys: [key] });
    await importReceipt(again.client, upload(JPEG), reader({ receipts: [cafe()], unreadable_reason: null }));
    expect(again.calls.upserts[0][0].dedupe_key).toBe(key);
    expect(again.calls.uploadUpdates[0]).toMatchObject({ status: "completed", row_count: 0, skipped_count: 1 });
  });

  it("keeps the readable receipts of a multi-receipt PDF and reports the others", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7 two receipts");
    const { client, calls } = fakeSupabase(pdf);
    const read = reader({ receipts: [cafe(), { ...supermarket(), total_jpy: null }], unreadable_reason: null });

    await importReceipt(client, upload(pdf, "pdf"), read);

    const [sent] = read.mock.calls[0] as unknown as [{ bytes: Uint8Array; mediaType: string }];
    expect(sent.mediaType).toBe("application/pdf");
    expect(Buffer.from(sent.bytes).equals(Buffer.from(pdf))).toBe(true);
    expect(calls.upserts[0]).toHaveLength(1);
    expect(calls.uploadUpdates[0]).toMatchObject({
      status: "needs_review",
      row_count: 1,
      skipped_count: 1,
      error_message: "読み取れなかったレシート: 2枚目: 合計金額を読み取れませんでした",
    });
  });

  it("flags a receipt whose numbers do not add up, but still saves it for review", async () => {
    const receipt = cafe();
    receipt.change_jpy = 450;
    const { client, calls } = fakeSupabase(JPEG);
    await importReceipt(client, upload(JPEG), reader({ receipts: [receipt], unreadable_reason: null }));
    const [row] = calls.upserts[0];
    expect(row.receipt_data).toMatchObject({ needs_attention: true });
    expect(row.confidence).toMatchObject({ payment: "low", total: "low" });
  });

  it("fails without calling the API when the bytes are not an image of the declared kind", async () => {
    const fake = new TextEncoder().encode("<html>not an image</html>");
    const { client, calls } = fakeSupabase(fake);
    const read = vi.fn();
    await importReceipt(client, upload(fake), read);
    expect(read).not.toHaveBeenCalled();
    expect(calls.uploadUpdates[0]).toMatchObject({ status: "failed", error_message: "JPEG・PNG画像として読み取れませんでした。" });

    const pdfAsImage = new TextEncoder().encode("%PDF-1.7");
    const second = fakeSupabase(pdfAsImage);
    await importReceipt(second.client, upload(pdfAsImage, "image"), read);
    expect(read).not.toHaveBeenCalled();
    expect(second.calls.uploadUpdates[0]).toMatchObject({ status: "failed" });
  });

  it("fails when the stored file differs from the declared size", async () => {
    const { client, calls } = fakeSupabase(JPEG);
    const read = vi.fn();
    await importReceipt(client, { ...upload(JPEG), byte_size: 999 }, read);
    expect(read).not.toHaveBeenCalled();
    expect(calls.uploadUpdates[0]).toMatchObject({ status: "failed" });
  });

  it("records why a file held no readable receipt", async () => {
    const { client, calls } = fakeSupabase(JPEG);
    await importReceipt(client, upload(JPEG), reader({ receipts: [], unreadable_reason: "画像がぼやけています" }));
    expect(calls.upserts).toHaveLength(0);
    expect(calls.uploadUpdates[0]).toMatchObject({
      status: "failed",
      error_message: "レシートを読み取れませんでした（画像がぼやけています）",
    });
  });

  it("records a temporary API failure so the user can upload again", async () => {
    const { client, calls } = fakeSupabase(JPEG);
    const read = vi.fn(async () => {
      throw new ReceiptReadUnavailableError("読み取りサービスが混み合っています。時間をおいてもう一度アップロードしてください。");
    });
    await importReceipt(client, upload(JPEG), read);
    expect(calls.uploadUpdates[0]).toMatchObject({ status: "failed", error_message: expect.stringContaining("混み合っています") });
  });

  it("throws on a database error so completeUpload records a generic failure", async () => {
    const { client } = fakeSupabase(JPEG, { failInsert: true });
    await expect(
      importReceipt(client, upload(JPEG), reader({ receipts: [cafe()], unreadable_reason: null })),
    ).rejects.toThrow(/経費を保存できませんでした/);
  });
});
