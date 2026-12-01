import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, TablesInsert } from "@/lib/supabase/database.types";
import type { UploadToProcess } from "@/lib/uploads/processing";
import { ReceiptFileError, detectReceiptMediaType } from "./file";
import { asJson, mapReceipt } from "./map";
import { ReceiptReadError, ReceiptReadUnavailableError, createReceiptReader, type ReceiptReader } from "./read";

type Supabase = SupabaseClient<Database>;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

async function setUploadResult(
  supabase: Supabase,
  uploadId: string,
  values: Pick<TablesInsert<"uploads">, "status" | "row_count" | "skipped_count" | "error_message">,
): Promise<void> {
  const { data, error } = await supabase
    .from("uploads")
    .update({ ...values, error_message: values.error_message ? truncate(values.error_message, 2000) : null })
    .eq("id", uploadId)
    .eq("status", "processing")
    .select("id");
  if (error) throw new Error(`アップロードの状態を更新できませんでした: ${error.message}`);
  if (data?.length === 0) {
    // Already closed out, e.g. marked failed by the stale sweep while this import ran long.
    console.error("importReceipt: upload was no longer processing; result not recorded", { uploadId, values });
  }
}

const markFailed = (supabase: Supabase, uploadId: string, message: string) =>
  setUploadResult(supabase, uploadId, { status: "failed", row_count: 0, skipped_count: 0, error_message: message });

async function loadCategoryIds(supabase: Supabase): Promise<Map<string, number>> {
  const { data, error } = await supabase.from("account_categories").select("id, code");
  if (error) throw new Error(`勘定科目を読み込めませんでした: ${error.message}`);
  return new Map(data.map((row) => [row.code, row.id]));
}

/**
 * Reads a receipt (JPEG / PNG / PDF) with Claude and records one expense per
 * receipt in the file, in `pending_review` for a person to confirm (KO-13).
 *
 * - The stored bytes are checked first: same size as declared, and a real
 *   JPEG / PNG / PDF by its magic bytes.
 * - Each receipt's numbers are cross-checked (検算); fields in a failed check
 *   get low confidence and the receipt is flagged `needs_attention`.
 * - The dedupe key is the file's hash plus the receipt's position, so
 *   uploading the same file again adds nothing.
 * - The upload ends in `needs_review` (something to review), `completed`
 *   (everything was already imported) or `failed` (with the reason).
 */
export async function importReceipt(
  supabase: Supabase,
  upload: UploadToProcess,
  readReceipt: ReceiptReader = createReceiptReader(),
): Promise<void> {
  if (upload.kind !== "pdf" && upload.kind !== "image") throw new Error(`レシートではありません: ${upload.kind}`);

  const { data: blob, error: downloadError } = await supabase.storage.from("uploads").download(upload.storage_path);
  if (downloadError || !blob) throw new Error(`原本を読み込めませんでした: ${downloadError?.message ?? "no data"}`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (upload.byte_size !== null && bytes.byteLength !== upload.byte_size) {
    await markFailed(supabase, upload.id, "保存されたファイルが送信内容と一致しませんでした。");
    return;
  }

  let extraction, model;
  try {
    ({ extraction, model } = await readReceipt({ bytes, mediaType: detectReceiptMediaType(bytes, upload.kind) }));
  } catch (error) {
    if (error instanceof ReceiptFileError || error instanceof ReceiptReadError || error instanceof ReceiptReadUnavailableError) {
      if (error.cause) console.error("importReceipt: read failed", error.cause);
      await markFailed(supabase, upload.id, error.message);
      return;
    }
    throw error;
  }

  if (extraction.receipts.length === 0) {
    const reason = extraction.unreadable_reason?.trim();
    await markFailed(supabase, upload.id, `レシートを読み取れませんでした${reason ? `（${reason}）` : "。"}`);
    return;
  }

  const categoryIds = await loadCategoryIds(supabase);
  const miscId = categoryIds.get("misc");
  if (miscId === undefined) throw new Error("勘定科目「雑費」(misc) が見つかりません。");
  const fileHash = createHash("sha256").update(bytes).digest("hex");
  const records: TablesInsert<"expenses">[] = [];
  const skipped: string[] = [];
  extraction.receipts.forEach((receipt, index) => {
    const mapped = mapReceipt(receipt, index, model);
    if (!mapped.ok) {
      skipped.push(extraction.receipts.length > 1 ? `${index + 1}枚目: ${mapped.reason}` : mapped.reason);
      return;
    }
    const { expense } = mapped;
    records.push({
      user_id: upload.user_id,
      upload_id: upload.id,
      date: expense.date,
      vendor: expense.vendor,
      description: expense.description,
      amount_jpy: expense.amount_jpy,
      category_id: categoryIds.get(expense.account_category) ?? miscId,
      source: "receipt",
      status: "pending_review",
      tax_type: expense.tax_type,
      invoice_number: expense.invoice_number,
      confidence: asJson(expense.confidence),
      receipt_data: asJson(expense.receipt_data),
      dedupe_key: `rcpt:${fileHash}:${index}`,
    });
  });

  if (records.length === 0) {
    await markFailed(supabase, upload.id, `レシートを取り込めませんでした: ${skipped.join("、")}`);
    return;
  }

  // ON CONFLICT (user_id, dedupe_key) DO NOTHING: returns only new rows.
  const { data: inserted, error: insertError } = await supabase
    .from("expenses")
    .upsert(records, { onConflict: "user_id,dedupe_key", ignoreDuplicates: true })
    .select("id");
  if (insertError) throw new Error(`経費を保存できませんでした: ${insertError.message}`);

  const duplicates = records.length - inserted.length;
  const notes = [
    ...(duplicates > 0 ? [`取り込み済みのレシート${duplicates}件をスキップしました`] : []),
    ...(skipped.length > 0 ? [`読み取れなかったレシート: ${skipped.join("、")}`] : []),
  ];
  await setUploadResult(supabase, upload.id, {
    status: inserted.length > 0 ? "needs_review" : "completed",
    row_count: inserted.length,
    skipped_count: duplicates + skipped.length,
    error_message: notes.length > 0 ? notes.join("。") : null,
  });
}
