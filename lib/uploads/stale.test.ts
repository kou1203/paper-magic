import { describe, expect, it } from "vitest";
import { STALE_MESSAGE, STALE_PROCESSING_MS, failStaleUploads, isStaleProcessing } from "./stale";

describe("isStaleProcessing", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const startedAgo = (ms: number) => new Date(now - ms).toISOString();

  it("is true only for claimed uploads still processing past the limit", () => {
    expect(isStaleProcessing({ status: "processing", processing_started_at: startedAgo(STALE_PROCESSING_MS + 1) }, now)).toBe(true);
    expect(isStaleProcessing({ status: "processing", processing_started_at: startedAgo(60_000) }, now)).toBe(false);
    // Not claimed yet (the browser may still be sending the file): left alone.
    expect(isStaleProcessing({ status: "processing", processing_started_at: null }, now)).toBe(false);
    expect(isStaleProcessing({ status: "needs_review", processing_started_at: startedAgo(STALE_PROCESSING_MS * 10) }, now)).toBe(false);
  });

  it("stays well above the upload page's maxDuration", () => {
    expect(STALE_PROCESSING_MS).toBeGreaterThan(300_000);
  });
});

describe("failStaleUploads", () => {
  it("fails the user's claimed uploads that started before the cutoff", async () => {
    const filters: [string, string, unknown][] = [];
    let values: unknown;
    const chain = {
      update: (v: unknown) => ((values = v), chain),
      eq: (column: string, value: unknown) => (filters.push(["eq", column, value]), chain),
      lt: (column: string, value: unknown) => (filters.push(["lt", column, value]), chain),
      then: (resolve: (r: { error: null }) => void) => resolve({ error: null }),
    };
    const supabase = { from: (table: string) => (expect(table).toBe("uploads"), chain) };

    const before = Date.now();
    await failStaleUploads(supabase as never, "user-1");

    expect(values).toEqual({ status: "failed", error_message: STALE_MESSAGE });
    expect(filters.slice(0, 2)).toEqual([
      ["eq", "user_id", "user-1"],
      ["eq", "status", "processing"],
    ]);
    const [, column, cutoff] = filters[2];
    expect(column).toBe("processing_started_at");
    expect(Date.parse(cutoff as string)).toBeLessThanOrEqual(before - STALE_PROCESSING_MS + 1000);
  });
});
