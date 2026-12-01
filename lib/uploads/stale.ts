import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Tables } from "@/lib/supabase/database.types";

/**
 * An importer that started this long ago and is still `processing` was cut off
 * (e.g. the server function hit its time limit) and will never finish. Well
 * above the upload page's maxDuration (300 s), so a live import is never hit.
 */
export const STALE_PROCESSING_MS = 10 * 60 * 1000;

export const STALE_MESSAGE = "処理が時間内に終わりませんでした。もう一度アップロードしてください。";

/** Whether an upload is stuck: claimed by an importer that never finished. */
export function isStaleProcessing(
  upload: Pick<Tables<"uploads">, "status" | "processing_started_at">,
  now: number = Date.now(),
): boolean {
  return (
    upload.status === "processing" &&
    upload.processing_started_at !== null &&
    now - Date.parse(upload.processing_started_at) > STALE_PROCESSING_MS
  );
}

/**
 * Marks the user's stuck uploads as failed, so none stays `processing` forever.
 * Best effort: a failure here must not block the action that called it.
 */
export async function failStaleUploads(supabase: SupabaseClient<Database>, userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_PROCESSING_MS).toISOString();
  const { error } = await supabase
    .from("uploads")
    .update({ status: "failed", error_message: STALE_MESSAGE })
    .eq("user_id", userId)
    .eq("status", "processing")
    .lt("processing_started_at", cutoff);
  if (error) console.error("failStaleUploads: update failed", error);
}
