import "server-only";
import { cache } from "react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { listCategories, type Category } from "@/lib/expenses/queries";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/database.types";
import { fieldStatuses, hasFieldToCheck, type FieldStatuses } from "./confidence";
import { nextIndex, pickCurrentIndex, queueLabels, sortQueue, type QueueEntry } from "./queue";
import { failedCheckDetails, readReceiptData } from "./receipt-data";

/**
 * How long the link to the original stays valid. The page is rendered again
 * after every confirm, skip and discard, so a fresh link is made each time;
 * this only has to outlast looking at one receipt.
 */
export const SIGNED_URL_SECONDS = 10 * 60;

/**
 * Upper bound for the queue. Matches PostgREST's max_rows (1000 on Supabase):
 * a larger limit would be capped silently.
 */
const MAX_QUEUE = 1000;

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type ReviewExpense = {
  id: string;
  date: string;
  vendor: string | null;
  amountJpy: number;
  categoryId: number;
  taxType: Tables<"expenses">["tax_type"];
  invoiceNumber: string | null;
  statuses: FieldStatuses;
  /** Explanations of the 検算 checks that failed. */
  failedChecks: string[];
  /** The 登録番号 as read when it was not a valid T + 13 digits (the field is then empty). */
  invoiceAsRead: string | null;
  /** A check failed or a field is uncertain: the 確認 stamp is shown. */
  needsAttention: boolean;
};

export type ReviewSource = {
  kind: "image" | "pdf";
  /** Short-lived link to the original; null when it could not be made. */
  url: string | null;
};

export type ReviewQueueRow = { id: string; label: string; amountJpy: number };

export type ReviewView =
  | { kind: "empty" }
  | {
      kind: "review";
      queue: ReviewQueueRow[];
      /** Position of the receipt being shown within `queue`. */
      index: number;
      expense: ReviewExpense;
      categories: Category[];
      fileLabel: string;
      /** When the file was uploaded, e.g. "6月24日 18:42"; null when the upload is gone. */
      uploadedAt: string | null;
      source: ReviewSource;
      /** The receipt "スキップ" goes to; null when this is the only one. */
      nextId: string | null;
    };

type QueueRow = QueueEntry & { storagePath: string | null; kind: "image" | "pdf" };

/** Every receipt of the user waiting for review (all uploads), in queue order. */
async function listQueue(supabase: Supabase, userId: string): Promise<QueueRow[]> {
  const { data, error } = await supabase
    .from("expenses")
    // index_in_file is pulled out of the jsonb so the (possibly large) receipt_data is not read for every row.
    .select("id, upload_id, amount_jpy, indexInFile:receipt_data->>index_in_file, uploads(file_name, kind, created_at, storage_path)")
    // Explicit owner filter (RLS enforces it too) so the (user_id, …) indexes are used.
    .eq("user_id", userId)
    .eq("source", "receipt")
    .eq("status", "pending_review")
    .limit(MAX_QUEUE);
  if (error) throw new Error(`確認待ちのレシートを読み込めませんでした: ${error.message}`);

  return sortQueue(
    data.map((row) => {
      const index = Number(row.indexInFile);
      return {
        id: row.id,
        uploadId: row.upload_id,
        fileName: row.uploads?.file_name ?? "元のファイルがありません",
        uploadedAt: row.uploads?.created_at ?? "",
        indexInFile: Number.isInteger(index) && index >= 0 ? index : 0,
        amountJpy: row.amount_jpy,
        storagePath: row.uploads?.storage_path ?? null,
        kind: row.uploads?.kind === "pdf" ? ("pdf" as const) : ("image" as const),
      };
    }),
  );
}

/** One waiting receipt with everything the form needs. `null` when it is no longer waiting. */
async function getExpense(supabase: Supabase, userId: string, id: string): Promise<ReviewExpense | null> {
  const { data, error } = await supabase
    .from("expenses")
    .select("id, date, vendor, amount_jpy, category_id, tax_type, invoice_number, confidence, receipt_data")
    .eq("id", id)
    .eq("user_id", userId)
    .eq("source", "receipt")
    .eq("status", "pending_review")
    .maybeSingle();
  if (error) throw new Error(`レシートを読み込めませんでした: ${error.message}`);
  if (!data) return null;

  const receipt = readReceiptData(data.receipt_data);
  const statuses = fieldStatuses(data.confidence);
  return {
    id: data.id,
    date: data.date,
    vendor: data.vendor,
    amountJpy: data.amount_jpy,
    categoryId: data.category_id,
    taxType: data.tax_type,
    invoiceNumber: data.invoice_number,
    statuses,
    failedChecks: failedCheckDetails(receipt),
    invoiceAsRead: data.invoice_number === null ? receipt.invoice_number_as_read : null,
    needsAttention: receipt.needs_attention || hasFieldToCheck(statuses),
  };
}

/** A link to the original that works for a few minutes, or null (the screen then says so and carries on). */
async function signReceiptUrl(supabase: Supabase, storagePath: string | null): Promise<string | null> {
  if (!storagePath) return null;
  try {
    const { data, error } = await supabase.storage.from("uploads").createSignedUrl(storagePath, SIGNED_URL_SECONDS);
    if (error || !data) {
      console.error("loadReview: could not sign the receipt URL", error);
      return null;
    }
    return data.signedUrl;
  } catch (cause) {
    console.error("loadReview: could not sign the receipt URL", cause);
    return null;
  }
}

/**
 * Everything the review screen shows: the queue, the receipt picked by the URL
 * (see `pickCurrentIndex`), its fields, and a link to the original. Reads the
 * session, so render it inside Suspense. Deduplicated per request, so the
 * header and the body can both ask.
 */
export const loadReview = cache(async (expenseId: string | null, uploadId: string | null): Promise<ReviewView> => {
  const user = await getCurrentUser();
  const supabase = await createClient();
  const [rows, categories] = await Promise.all([listQueue(supabase, user.id), listCategories()]);

  const index = pickCurrentIndex(rows, { expenseId, uploadId });
  if (index < 0) return { kind: "empty" };
  const current = rows[index];

  const [expense, url] = await Promise.all([
    getExpense(supabase, user.id, current.id),
    signReceiptUrl(supabase, current.storagePath),
  ]);
  // Confirmed or discarded elsewhere between the two reads. Failing the render lets "もう一度読み込む" show the fresh queue.
  if (!expense) throw new Error("確認待ちのレシートが更新されました。もう一度読み込んでください。");

  const next = nextIndex(rows.length, index);
  const labels = queueLabels(rows);
  return {
    kind: "review",
    queue: rows.map((row, i) => ({ id: row.id, label: labels[i], amountJpy: row.amountJpy })),
    index,
    expense,
    categories,
    fileLabel: labels[index],
    uploadedAt: current.uploadedAt ? formatDateTime(current.uploadedAt) : null,
    source: { kind: current.kind, url },
    nextId: next === null ? null : rows[next].id,
  };
});
