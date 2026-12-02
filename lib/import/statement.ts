import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, TablesInsert } from "@/lib/supabase/database.types";
import type { UploadToProcess } from "@/lib/uploads/processing";
import { parseCsvStatement, parseXlsxStatement } from "./parse";
import { StatementFormatError, dedupeSource, normaliseCategory, summariseErrors, truncate, type ParsedStatement } from "./table";

type Supabase = SupabaseClient<Database>;

/** Rows per insert request. */
const CHUNK = 500;

/** Stable, fixed-length dedupe key (the source text can exceed the column limit). */
function dedupeKey(source: string): string {
  return `stmt:${createHash("sha256").update(source).digest("hex")}`;
}

/** Records a failure; throws if even that fails, so the caller's fallback runs. */
async function markFailed(
  supabase: Supabase,
  uploadId: string,
  message: string,
  rowCount = 0,
  skippedCount = 0,
): Promise<void> {
  const { error } = await supabase
    .from("uploads")
    .update({ status: "failed", error_message: truncate(message, 2000), row_count: rowCount, skipped_count: skippedCount })
    .eq("id", uploadId)
    .eq("status", "processing");
  if (error) throw new Error(`アップロードの状態を更新できませんでした: ${error.message}`);
}

/** Maps imported category names to account categories; unknown names go to 雑費. */
async function loadCategoryResolver(supabase: Supabase): Promise<(name: string | null) => number> {
  const [mappings, misc] = await Promise.all([
    supabase.from("category_mappings").select("source_category, category_id"),
    supabase.from("account_categories").select("id").eq("code", "misc").single(),
  ]);
  if (mappings.error || misc.error) {
    throw new Error(`勘定科目の対応表を読み込めませんでした: ${(mappings.error ?? misc.error)?.message}`);
  }
  const byName = new Map(mappings.data.map((m) => [normaliseCategory(m.source_category), m.category_id]));
  return (name) => (name !== null && byName.get(name)) || misc.data.id;
}

async function readUpload(supabase: Supabase, upload: UploadToProcess): Promise<ParsedStatement> {
  const { data, error } = await supabase.storage.from("uploads").download(upload.storage_path);
  if (error || !data) throw new Error(`原本を読み込めませんでした: ${error?.message ?? "no data"}`);
  const bytes = new Uint8Array(await data.arrayBuffer());
  // The object must still be the one that was checked when the upload completed.
  if (upload.byte_size !== null && bytes.byteLength !== upload.byte_size) {
    throw new StatementFormatError("保存されたファイルが送信内容と一致しませんでした。");
  }
  const options = { fileName: upload.file_name };
  return upload.kind === "xlsx" ? parseXlsxStatement(bytes, options) : parseCsvStatement(bytes, options);
}

/**
 * Imports a bank or card statement (CSV / xlsx) into confirmed expenses.
 *
 * Lines already imported (same date, amount and description, by their
 * position among identical lines) are skipped via the (user_id, dedupe_key)
 * unique key, so importing the same file twice adds nothing. Unreadable lines
 * are skipped and summarised on the upload; a file with no usable lines fails.
 */
export async function importStatement(supabase: Supabase, upload: UploadToProcess): Promise<void> {
  let parsed: ParsedStatement;
  try {
    parsed = await readUpload(supabase, upload);
  } catch (error) {
    if (error instanceof StatementFormatError) {
      await markFailed(supabase, upload.id, error.message);
      return;
    }
    throw error;
  }

  if (parsed.rows.length === 0) {
    const detail = parsed.errors.length > 0 ? `（${summariseErrors(parsed.errors)}）` : "";
    await markFailed(supabase, upload.id, `取り込める明細行がありませんでした${detail}`);
    return;
  }

  const notes: string[] = [];
  if (parsed.errors.length > 0) notes.push(`読み取れなかった行: ${summariseErrors(parsed.errors)}`);
  if (parsed.skippedDeposits > 0) notes.push(`入金の行（${parsed.skippedDeposits}件）は経費ではないため取り込んでいません`);

  const resolveCategory = await loadCategoryResolver(supabase);
  const keys = dedupeSource(parsed.rows);
  const records: TablesInsert<"expenses">[] = parsed.rows.map((row, i) => ({
    user_id: upload.user_id,
    upload_id: upload.id,
    date: row.date,
    description: row.description,
    category_id: resolveCategory(row.sourceCategory),
    source_category: row.sourceCategory,
    source: "csv",
    amount_jpy: row.amountJpy,
    status: "confirmed",
    dedupe_key: dedupeKey(keys[i]),
  }));

  let inserted = 0;
  for (let i = 0; i < records.length; i += CHUNK) {
    // ON CONFLICT (user_id, dedupe_key) DO NOTHING: returns only new rows.
    const { data, error } = await supabase
      .from("expenses")
      .upsert(records.slice(i, i + CHUNK), { onConflict: "user_id,dedupe_key", ignoreDuplicates: true })
      .select("id");
    if (error) {
      // Earlier chunks are already saved. Say so plainly; uploading the same
      // file again is safe, because saved lines are skipped by their keys.
      console.error("importStatement: chunk failed", error);
      const done = inserted > 0 ? `${inserted}件を保存した後に` : "";
      // Lines before the failed chunk that were already imported earlier, plus the unreadable
      // and deposit lines found while reading: what was skipped up to here.
      const handled = i; // up to the chunk that failed, which was not saved and is not "skipped"
      const skipped = handled - inserted + parsed.errors.length + parsed.skippedDeposits;
      await markFailed(
        supabase,
        upload.id,
        [`${done}保存に失敗しました。同じファイルをもう一度アップロードすると、残りの行を取り込めます。`, ...notes].join(" / "),
        inserted,
        skipped,
      );
      return;
    }
    inserted += data.length;
  }

  const duplicates = records.length - inserted;
  const { error } = await supabase
    .from("uploads")
    .update({
      status: "completed",
      row_count: inserted,
      skipped_count: duplicates + parsed.errors.length + parsed.skippedDeposits,
      error_message: notes.length > 0 ? notes.join(" / ") : null,
    })
    .eq("id", upload.id)
    .eq("status", "processing");
  if (error) throw new Error(`アップロードを更新できませんでした: ${error.message}`);
}
