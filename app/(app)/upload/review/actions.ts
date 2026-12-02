"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { parseUuid, reviewHref } from "@/lib/review/queue";
import {
  parseReviewInput,
  type ReviewFieldErrors,
  type ReviewValues,
  readReviewValues,
} from "@/lib/review/validation";
import { createClient } from "@/lib/supabase/server";

export type ReviewFormState = {
  error?: string;
  fieldErrors?: ReviewFieldErrors;
  /** What was typed, so the form keeps it after an error. */
  values?: ReviewValues;
};

const SAVE_FAILED =
  "保存できませんでした。時間をおいてもう一度お試しください。";
const GONE = "このレシートを特定できませんでした。一覧から選び直してください。";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** When no receipt of the upload is waiting any more, the upload is done. */
async function completeUploadIfDone(
  supabase: Supabase,
  userId: string,
  uploadId: string | null,
) {
  if (!uploadId) return;
  const { count, error } = await supabase
    .from("expenses")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("upload_id", uploadId)
    .eq("status", "pending_review");
  if (error) {
    console.error("completeUploadIfDone: count failed", error);
    return;
  }
  if (count !== 0) return;
  const { error: updateError } = await supabase
    .from("uploads")
    .update({ status: "completed" })
    .eq("id", uploadId)
    .eq("user_id", userId)
    .eq("status", "needs_review");
  if (updateError)
    console.error("completeUploadIfDone: update failed", updateError);
}

/** Validates and saves the form, marks the receipt confirmed, then goes to `nextId`. */
export async function confirmReceipt(
  expenseId: string,
  nextId: string | null,
  _prev: ReviewFormState,
  formData: FormData,
): Promise<ReviewFormState> {
  const values = readReviewValues(formData);
  const id = parseUuid(expenseId);
  if (!id) return { error: GONE, values };
  const parsed = parseReviewInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors, values };

  const user = await getCurrentUser();
  try {
    const supabase = await createClient();
    const { date, vendor, amountJpy, categoryId, taxType, invoiceNumber } =
      parsed.data;
    const { data, error } = await supabase
      .from("expenses")
      .update({
        date,
        vendor,
        amount_jpy: amountJpy,
        category_id: categoryId,
        tax_type: taxType,
        invoice_number: invoiceNumber,
        status: "confirmed",
      })
      .eq("id", id)
      .eq("user_id", user.id)
      .eq("source", "receipt")
      .eq("status", "pending_review")
      .select("id, upload_id");
    if (error) {
      if (error.code === "23503")
        return {
          fieldErrors: { categoryId: "勘定科目を選択してください" },
          values,
        };
      console.error("confirmReceipt failed", error);
      return { error: SAVE_FAILED, values };
    }
    if (data.length > 0) await completeUploadIfDone(supabase, user.id, data[0].upload_id);
  } catch (cause) {
    console.error("confirmReceipt threw", cause);
    return { error: SAVE_FAILED, values };
  }
  // Confirmed or discarded elsewhere in the meantime: carry on with the next receipt.
  redirect(reviewHref(parseUuid(nextId)));
}

/** Deletes a waiting receipt (the original file stays in Storage), then goes to `nextId`. */
export async function discardReceipt(
  expenseId: string,
  nextId: string | null,
): Promise<ReviewFormState> {
  const id = parseUuid(expenseId);
  if (!id) return { error: GONE };

  const user = await getCurrentUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("expenses")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("source", "receipt")
    .eq("status", "pending_review")
    .select("id, upload_id");
  if (error) {
    console.error("discardReceipt failed", error);
    return {
      error: "破棄できませんでした。時間をおいてもう一度お試しください。",
    };
  }
  // Already gone (discarded or confirmed elsewhere): the goal is met, carry on.
  if (data.length > 0)
    await completeUploadIfDone(supabase, user.id, data[0].upload_id);
  redirect(reviewHref(parseUuid(nextId)));
}
