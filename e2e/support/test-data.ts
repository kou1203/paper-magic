import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loginThrottleKey } from "@/lib/auth/login-throttle";
import { testUser } from "./test-user";

/** Every file this suite uploads starts with this; cleanup never touches other uploads. */
export const E2E_FILE_PREFIX = "e2e-";

/**
 * Data of a run that is older than this is taken to be left over from an
 * interrupted run and may be removed by the next one. Younger data may belong to
 * a run that is still going (another worktree using the same account).
 */
export const STALE_AFTER_MS = 5 * 60 * 1000;

/** A prefix unique to one test run: `e2e-<id>-`. Cleanup after the run removes only this. */
export function newRunPrefix(): string {
  return `${E2E_FILE_PREFIX}${randomUUID().slice(0, 8)}-`;
}

/**
 * A sample statement under src/csv with what its rows should add up to.
 * The sample files hold one month each, every row dated in that month.
 */
export function sampleCsv(month: string, year?: number) {
  const file = path.join(__dirname, "..", "..", "src", "csv", `${month}-expense.csv`);
  const original = readFileSync(file).toString("utf8");
  // Optionally the same statement in another year ("2024-06-01" → "2022-06-01"), so a test can
  // import it without meeting dates other tests use.
  // (Dates are rewritten as text, so a statement with a 02-29 would break in a non-leap year; the samples have none.)
  const text = year === undefined ? original : original.replace(/^(\uFEFF?)2024-/gm, `$1${year}-`);
  const buffer = Buffer.from(text, "utf8");
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(1);
  const amounts = lines.map((line) => Number(line.split(",").at(-1)));
  if (amounts.length === 0 || !amounts.every(Number.isInteger)) throw new Error(`${month} のサンプルCSVの金額を読み取れません`);
  return { buffer, rows: lines.length, total: amounts.reduce((sum, n) => sum + n, 0) };
}

/** The test account's own client (signed in), under the same row-level security as the app. */
async function testAccountClient(): Promise<SupabaseClient> {
  const user = testUser();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!user || !url || !key) throw new Error("テスト用アカウントと Supabase の環境変数が必要です。");
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error } = await supabase.auth.signInWithPassword(user);
    if (!error) return supabase;
    lastError = error.message;
  }
  throw new Error(`テスト用アカウントでログインできませんでした: ${lastError}`);
}

let sharedClient: Promise<SupabaseClient> | undefined;

/**
 * One signed-in client per test worker, reused by every helper: signing in for
 * each call would run into the auth rate limit. (persistSession is off, so
 * nothing outlives the process.)
 */
function withTestAccount<T>(work: (supabase: SupabaseClient) => Promise<T>): Promise<T> {
  sharedClient ??= testAccountClient().catch((error: unknown) => {
    sharedClient = undefined; // let the next call try again
    throw error;
  });
  return sharedClient.then(work);
}

/**
 * Removes the uploads whose file name starts with `prefix`, with their expenses
 * and original files. When `olderThanMs` is given, only uploads created earlier
 * than that are removed. The original files go first, and every step runs even
 * if another fails, so that a failure never leaves records pointing nowhere:
 * what could not be removed is reported together at the end.
 */
export async function removeUploads(prefix: string, olderThanMs?: number): Promise<void> {
  await withTestAccount(async (supabase) => {
    let query = supabase.from("uploads").select("id, storage_path").like("file_name", `${prefix}%`);
    if (olderThanMs !== undefined) query = query.lt("created_at", new Date(Date.now() - olderThanMs).toISOString());
    const { data: uploads, error } = await query;
    if (error) throw new Error(`アップロード履歴を読み込めませんでした: ${error.message}`);
    if (uploads.length === 0) return;

    const ids = uploads.map((u) => u.id);
    const problems: string[] = [];
    const files = await supabase.storage.from("uploads").remove(uploads.map((u) => u.storage_path));
    if (files.error) problems.push(`原本: ${files.error.message}`);
    const expenses = await supabase.from("expenses").delete().in("upload_id", ids);
    if (expenses.error) problems.push(`経費: ${expenses.error.message}`);
    // Records stay when the files could not be removed, so the next run can find them again.
    if (!files.error && !expenses.error) {
      const records = await supabase.from("uploads").delete().in("id", ids);
      if (records.error) problems.push(`履歴: ${records.error.message}`);
    }
    if (problems.length > 0) throw new Error(`テストデータを削除できませんでした（${problems.join(" / ")}）`);
  });
}

/** Number and total of the test account's expenses dated from `from` up to (not including) `before` (`YYYY-MM-DD`), from the database. */
export async function expensesBetween(from: string, before: string): Promise<{ count: number; total: number }> {
  return withTestAccount(async (supabase) => {
    const { data, error } = await supabase.from("expenses").select("amount_jpy").gte("date", from).lt("date", before).limit(5000);
    if (error) throw new Error(`経費を読み込めませんでした: ${error.message}`);
    return { count: data.length, total: data.reduce((sum, row) => sum + row.amount_jpy, 0) };
  });
}

/** Number and total of the test account's confirmed expenses in a month (`YYYY-MM`), straight from the database. */
export async function expensesInMonth(month: string): Promise<{ count: number; total: number }> {
  return withTestAccount(async (supabase) => {
    const [year, mm] = month.split("-").map(Number);
    const next = mm === 12 ? `${year + 1}-01-01` : `${year}-${String(mm + 1).padStart(2, "0")}-01`;
    const { data, error } = await supabase
      .from("expenses")
      .select("amount_jpy")
      .gte("date", `${month}-01`)
      .lt("date", next)
      .limit(5000);
    if (error) throw new Error(`経費を読み込めませんでした: ${error.message}`);
    return { count: data.length, total: data.reduce((sum, row) => sum + row.amount_jpy, 0) };
  });
}

/** A valid 1×1 PNG, enough for the review screen to show an original. */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export type SeedReceipt = {
  date: string;
  vendor: string;
  amountJpy: number;
  /** Confidence per form field; anything not "high" shows 要確認. */
  confidence: Record<string, "high" | "medium" | "low">;
  /** Explanation of a failed 検算, shown above the form. */
  failedCheck?: string;
};

const ALL_HIGH = { date: "high", store_name: "high", total: "high", account_category: "high", tax_breakdown: "high", invoice_number: "high" } as const;
export const confidenceWith = (overrides: Record<string, "high" | "medium" | "low">) => ({ ...ALL_HIGH, ...overrides });

/**
 * Creates one upload waiting for review, with an original image and one
 * pending receipt per entry (in the order given), as if the AI had just read
 * them. The upload's file name starts with `prefix`, so removeUploads cleans up.
 */
export async function seedPendingReceipts(prefix: string, receipts: SeedReceipt[]) {
  return withTestAccount(async (supabase) => {
    const { data: auth } = await supabase.auth.getUser();
    const userId = auth.user?.id;
    if (!userId) throw new Error("テスト用アカウントの ID を取得できませんでした。");
    const category = await supabase.from("account_categories").select("id").eq("code", "supplies").single();
    if (category.error) throw new Error(`勘定科目を読み込めませんでした: ${category.error.message}`);

    const uploadId = randomUUID();
    const storagePath = `${userId}/${uploadId}/original.png`;
    // The record first: if saving the image then fails, removeUploads still finds the path.
    const upload = await supabase.from("uploads").insert({
      id: uploadId,
      kind: "image",
      file_name: `${prefix}receipt.png`,
      storage_path: storagePath,
      byte_size: TINY_PNG.byteLength,
      status: "needs_review",
      row_count: receipts.length,
    });
    if (upload.error) throw new Error(`アップロードを作成できませんでした: ${upload.error.message}`);
    const file = await supabase.storage.from("uploads").upload(storagePath, TINY_PNG, { contentType: "image/png" });
    if (file.error) throw new Error(`原本を保存できませんでした: ${file.error.message}`);

    const expenseIds: string[] = [];
    for (const [index, receipt] of receipts.entries()) {
      const id = randomUUID();
      const failed = receipt.failedCheck ? [{ name: "subtotal", ok: false, detail: receipt.failedCheck }] : [];
      const expense = await supabase.from("expenses").insert({
        id,
        upload_id: uploadId,
        date: receipt.date,
        description: receipt.vendor,
        vendor: receipt.vendor,
        category_id: category.data.id,
        amount_jpy: receipt.amountJpy,
        source: "receipt",
        status: "pending_review",
        tax_type: "standard_10",
        confidence: receipt.confidence,
        receipt_data: { checks: failed, needs_attention: failed.length > 0, invoice_number_as_read: null, index_in_file: index },
      });
      if (expense.error) throw new Error(`確認待ちの経費を作成できませんでした: ${expense.error.message}`);
      expenseIds.push(id);
    }
    return { uploadId, expenseIds };
  });
}

/** One expense as stored, or null when it no longer exists. */
export async function readExpense(id: string) {
  return withTestAccount(async (supabase) => {
    const { data, error } = await supabase
      .from("expenses")
      .select("status, date, vendor, amount_jpy, invoice_number")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`経費を読み込めませんでした: ${error.message}`);
    return data;
  });
}

export async function readUploadStatus(id: string): Promise<string | null> {
  return withTestAccount(async (supabase) => {
    const { data, error } = await supabase.from("uploads").select("status").eq("id", id).maybeSingle();
    if (error) throw new Error(`アップロードを読み込めませんでした: ${error.message}`);
    return data?.status ?? null;
  });
}

/** How many receipts of the test account are waiting for review, in all uploads (the review queue is account-wide). */
export async function countPendingReceipts(): Promise<number> {
  return withTestAccount(async (supabase) => {
    const { count, error } = await supabase
      .from("expenses")
      .select("id", { count: "exact", head: true })
      .eq("source", "receipt")
      .eq("status", "pending_review");
    if (error) throw new Error(`確認待ちを数えられませんでした: ${error.message}`);
    return count ?? 0;
  });
}

/** Whether the login throttle can be exercised: it needs its shared secret (see .env.example). */
export function throttleSecret(): string | null {
  return process.env.LOGIN_THROTTLE_SECRET || null;
}

/**
 * Gives an account its login attempts back, the way a successful sign-in does
 * (the database function the app itself calls). Works only with the throttle secret.
 */
export async function clearLoginThrottle(email: string): Promise<void> {
  const secret = throttleSecret();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!secret || !url || !key) throw new Error("LOGIN_THROTTLE_SECRET と Supabase の環境変数が必要です。");
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await supabase.rpc("login_record_success", { p_key: loginThrottleKey(email), p_secret: secret });
  if (error) throw new Error(`ログイン試行の回数を戻せませんでした: ${error.message}`);
}
