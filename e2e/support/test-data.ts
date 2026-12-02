import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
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
export function sampleCsv(month: string) {
  const file = path.join(__dirname, "..", "..", "src", "csv", `${month}-expense.csv`);
  const buffer = readFileSync(file);
  const lines = buffer
    .toString("utf8")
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

async function withTestAccount<T>(work: (supabase: SupabaseClient) => Promise<T>): Promise<T> {
  const supabase = await testAccountClient();
  try {
    return await work(supabase);
  } finally {
    await supabase.auth.signOut({ scope: "local" });
  }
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
