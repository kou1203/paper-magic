import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { importStatement } from "@/lib/import/statement";
import { importReceipt } from "@/lib/receipts/import";
import type { Database, Tables } from "@/lib/supabase/database.types";

export type UploadToProcess = Pick<
  Tables<"uploads">,
  "id" | "user_id" | "kind" | "storage_path" | "file_name" | "byte_size"
>;

/**
 * Hands a stored upload to the importer for its kind. Called once the original
 * file is confirmed to be in Storage.
 *
 * - csv / xlsx → importStatement (parse rows, map categories, insert confirmed expenses)
 * - pdf / image → importReceipt (read the receipt with Claude, insert pending_review expenses)
 *
 * Each importer must move the upload to `completed`, `needs_review` or `failed`.
 * Importers must not trust the stored bytes: check the file signature (magic
 * bytes) before parsing, e.g. `%PDF-`, `FF D8 FF` (JPEG), `89 50 4E 47` (PNG),
 * `50 4B 03 04` (xlsx).
 */
export async function startProcessing(
  supabase: SupabaseClient<Database>,
  upload: UploadToProcess,
): Promise<void> {
  switch (upload.kind) {
    case "csv":
    case "xlsx":
      return importStatement(supabase, upload);
    case "pdf":
    case "image":
      return importReceipt(supabase, upload);
    default: {
      const unhandled: never = upload.kind;
      throw new Error(`未対応のアップロード種別です: ${String(unhandled)}`);
    }
  }
}
