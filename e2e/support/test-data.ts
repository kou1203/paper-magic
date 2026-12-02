import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testUser } from "./test-user";

/** Names of files this suite uploads start with this, so cleanup never touches anything else. */
export const E2E_FILE_PREFIX = "e2e-";

/** A file name unique to this run, e.g. `e2e-1733100000000-2024-06-expense.csv`. */
export function uniqueFileName(base: string): string {
  return `${E2E_FILE_PREFIX}${Date.now()}-${base}`;
}

/** A sample statement under src/csv with what its rows should add up to. */
export function sampleCsv(month: string) {
  const file = path.join(__dirname, "..", "..", "src", "csv", `${month}-expense.csv`);
  const buffer = readFileSync(file);
  const lines = buffer.toString("utf8").replace(/^﻿/, "").trim().split("\n").slice(1);
  const amounts = lines.map((line) => Number(line.split(",").at(-1)));
  return { buffer, rows: lines.length, total: amounts.reduce((sum, n) => sum + n, 0) };
}

/** The test account's own client (signed in), under the same row-level security as the app. */
async function testAccountClient() {
  const user = testUser();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!user || !url || !key) throw new Error("テスト用アカウントと Supabase の環境変数が必要です。");
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await supabase.auth.signInWithPassword(user);
  if (error) throw new Error(`テスト用アカウントでログインできませんでした: ${error.message}`);
  return supabase;
}

/**
 * Removes what this suite's uploads created: the imported expenses, the upload
 * records and the original files in Storage. Only uploads whose file name starts
 * with E2E_FILE_PREFIX are touched. Safe to run when there is nothing to remove.
 */
export async function removeE2eUploads(): Promise<void> {
  const supabase = await testAccountClient();
  try {
    const { data: uploads, error } = await supabase
      .from("uploads")
      .select("id, storage_path")
      .like("file_name", `${E2E_FILE_PREFIX}%`);
    if (error) throw new Error(`アップロード履歴を読み込めませんでした: ${error.message}`);
    if (uploads.length === 0) return;

    const ids = uploads.map((u) => u.id);
    const expenses = await supabase.from("expenses").delete().in("upload_id", ids);
    if (expenses.error) throw new Error(`経費を削除できませんでした: ${expenses.error.message}`);
    const records = await supabase.from("uploads").delete().in("id", ids);
    if (records.error) throw new Error(`アップロード履歴を削除できませんでした: ${records.error.message}`);
    const files = await supabase.storage.from("uploads").remove(uploads.map((u) => u.storage_path));
    if (files.error) throw new Error(`原本を削除できませんでした: ${files.error.message}`);
  } finally {
    await supabase.auth.signOut({ scope: "local" });
  }
}
