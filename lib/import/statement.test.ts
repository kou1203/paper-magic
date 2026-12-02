import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { importStatement } = await import("./statement");

type Result = { data?: unknown; error?: { message: string } | null };

/**
 * Minimal stand-in for the Supabase client: records every write and answers
 * each query from a script keyed by table and operation.
 */
function fakeSupabase(options: {
  file: string;
  upsertResults?: Result[];
  failUploadUpdate?: boolean;
}) {
  const upsertResults = [...(options.upsertResults ?? [])];
  const calls = { upserts: [] as unknown[][], uploadUpdates: [] as Record<string, unknown>[] };

  const builder = (table: string) => {
    let op: "select" | "update" | "upsert" = "select";
    let payload: unknown;
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    for (const m of ["eq", "is", "in", "order", "limit"]) chain[m] = self;
    chain.select = () => chain;
    chain.update = (values: Record<string, unknown>) => {
      op = "update";
      payload = values;
      return chain;
    };
    chain.upsert = (rows: unknown[]) => {
      op = "upsert";
      payload = rows;
      return chain;
    };
    chain.single = () => chain;
    chain.then = (resolve: (r: Result) => void) => {
      if (table === "category_mappings") return resolve({ data: [{ source_category: "食費/外食", category_id: 5 }], error: null });
      if (table === "account_categories") return resolve({ data: { id: 12 }, error: null });
      if (table === "expenses" && op === "upsert") {
        calls.upserts.push(payload as unknown[]);
        const next = upsertResults.shift() ?? { data: (payload as unknown[]).map((_, i) => ({ id: String(i) })), error: null };
        return resolve(next);
      }
      if (table === "uploads" && op === "update") {
        calls.uploadUpdates.push(payload as Record<string, unknown>);
        return resolve({ error: options.failUploadUpdate ? { message: "boom" } : null });
      }
      return resolve({ data: null, error: null });
    };
    return chain;
  };

  const bytes = new TextEncoder().encode(options.file);
  const client = {
    from: builder,
    storage: { from: () => ({ download: async () => ({ data: new Blob([bytes]), error: null }) }) },
  };
  return { client: client as never, calls, byteSize: bytes.byteLength };
}

const upload = (byteSize: number) => ({
  id: "u1",
  user_id: "user-1",
  kind: "csv" as const,
  storage_path: "user-1/u1/original.csv",
  file_name: "a.csv",
  byte_size: byteSize,
});

const csv = (n: number) =>
  ["date,description,category,amount_jpy", ...Array.from({ length: n }, (_, i) => `2024-06-01,店${i},食費/外食,${100 + i}`)].join("\n");

describe("importStatement", () => {
  it("saves rows with mapped categories and marks the upload completed", async () => {
    const fake = fakeSupabase({ file: csv(3) });
    await importStatement(fake.client, upload(fake.byteSize));
    const rows = fake.calls.upserts[0] as { category_id: number; user_id: string; dedupe_key: string }[];
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.category_id === 5 && r.user_id === "user-1" && r.dedupe_key.startsWith("stmt:"))).toBe(true);
    expect(fake.calls.uploadUpdates.at(-1)).toMatchObject({ status: "completed", row_count: 3, skipped_count: 0, error_message: null });
  });

  it("counts every row as skipped when all were imported before", async () => {
    const fake = fakeSupabase({ file: csv(3), upsertResults: [{ data: [], error: null }] });
    await importStatement(fake.client, upload(fake.byteSize));
    expect(fake.calls.uploadUpdates.at(-1)).toMatchObject({ status: "completed", row_count: 0, skipped_count: 3 });
  });

  it("records how many rows were saved when a later chunk fails", async () => {
    const fake = fakeSupabase({
      file: csv(600),
      upsertResults: [{ data: Array.from({ length: 500 }, (_, i) => ({ id: String(i) })), error: null }, { error: { message: "network" } }],
    });
    await importStatement(fake.client, upload(fake.byteSize));
    expect(fake.calls.upserts).toHaveLength(2);
    const failed = fake.calls.uploadUpdates.at(-1);
    expect(failed).toMatchObject({ status: "failed", row_count: 500 });
    expect(String(failed?.error_message)).toContain("500件を保存した後に");
  });

  it("also records the skipped lines and their reasons when a chunk fails", async () => {
    // 600 good rows, one unreadable row, and the second chunk (100 rows) fails.
    const fake = fakeSupabase({
      file: `${csv(600)}\nbad-date,店X,食費/外食,100`,
      upsertResults: [{ data: Array.from({ length: 450 }, (_, i) => ({ id: String(i) })), error: null }, { error: { message: "network" } }],
    });
    await importStatement(fake.client, upload(fake.byteSize));
    const failed = fake.calls.uploadUpdates.at(-1);
    // 450 saved of the first 500: 50 were imported before. One unreadable row. The failing chunk counts as handled.
    expect(failed).toMatchObject({ status: "failed", row_count: 450, skipped_count: 150 + 1 });
    expect(String(failed?.error_message)).toContain("450件を保存した後に");
    expect(String(failed?.error_message)).toContain("読み取れなかった行: 602行目: 日付を読み取れません");
  });

  it("fails with the format message when no header is found", async () => {
    const fake = fakeSupabase({ file: "foo,bar\n1,2\n" });
    await importStatement(fake.client, upload(fake.byteSize));
    expect(fake.calls.upserts).toHaveLength(0);
    expect(fake.calls.uploadUpdates.at(-1)).toMatchObject({ status: "failed" });
    expect(String(fake.calls.uploadUpdates.at(-1)?.error_message)).toContain("日付・摘要・金額の列");
  });

  it("fails when the stored file differs from the declared size", async () => {
    const fake = fakeSupabase({ file: csv(1) });
    await importStatement(fake.client, upload(fake.byteSize + 1));
    expect(fake.calls.uploadUpdates.at(-1)).toMatchObject({ status: "failed" });
  });

  it("throws when even marking the upload failed does not work, so the caller can react", async () => {
    const fake = fakeSupabase({ file: "foo,bar\n", failUploadUpdate: true });
    await expect(importStatement(fake.client, upload(fake.byteSize))).rejects.toThrow(/状態を更新できませんでした/);
  });
});
