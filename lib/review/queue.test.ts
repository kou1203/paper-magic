import { describe, expect, it } from "vitest";
import {
  circledNumber,
  nextIndex,
  parseReviewParams,
  parseUuid,
  pickCurrentIndex,
  queueLabels,
  reviewHref,
  sortQueue,
  type QueueEntry,
} from "./queue";

const A = "3f2b8c1e-9d4a-4e7b-8a61-0c5d2e9f7a13";
const B = "7c1d4a52-2b8e-4f0a-9c36-5e1f8a7b2d40";
const C = "b9e0a3d7-6c15-4d82-a4f9-1d2c3b4a5e66";

const entry = (overrides: Partial<QueueEntry> & Pick<QueueEntry, "id">): QueueEntry => ({
  uploadId: "up-1",
  fileName: "IMG_4021.jpg",
  uploadedAt: "2026-06-24T09:42:00+00:00",
  indexInFile: 0,
  amountJpy: 1280,
  ...overrides,
});

describe("parseReviewParams", () => {
  it("reads ?expense= and ?upload= and lower-cases them", () => {
    expect(parseReviewParams({ expense: A.toUpperCase(), upload: B })).toEqual({ expenseId: A, uploadId: B });
  });

  it.each([
    ["not a uuid", "abc"],
    ["empty", ""],
    ["repeated", [A, B]],
    ["missing", undefined],
    ["a uuid with trailing text", `${A}x`],
  ])("ignores a value that is %s", (_name, value) => {
    expect(parseReviewParams({ expense: value, upload: value })).toEqual({ expenseId: null, uploadId: null });
  });
});

describe("parseUuid", () => {
  it("accepts a uuid and rejects everything else", () => {
    expect(parseUuid(A)).toBe(A);
    expect(parseUuid("1")).toBeNull();
    expect(parseUuid(null)).toBeNull();
    expect(parseUuid(42)).toBeNull();
  });
});

describe("sortQueue", () => {
  it("orders by upload time, then file name, then position in the file", () => {
    const sorted = sortQueue([
      entry({ id: "e", fileName: "b.pdf", indexInFile: 1 }),
      entry({ id: "d", fileName: "b.pdf", indexInFile: 0 }),
      entry({ id: "c", fileName: "a.jpg", uploadedAt: "2026-06-24T09:43:00+00:00" }),
      entry({ id: "b", fileName: "a.jpg" }),
      entry({ id: "a", fileName: "z.jpg", uploadedAt: "2026-06-23T09:00:00+00:00" }),
    ]);
    expect(sorted.map((e) => e.id)).toEqual(["a", "b", "d", "e", "c"]);
  });

  it("compares numbers in file names as numbers", () => {
    const sorted = sortQueue([
      entry({ id: "10", fileName: "receipt_10.jpg" }),
      entry({ id: "2", fileName: "receipt_2.jpg" }),
      entry({ id: "1", fileName: "receipt_1.jpg" }),
    ]);
    expect(sorted.map((e) => e.id)).toEqual(["1", "2", "10"]);
  });

  it("reads timestamps by value, whatever their written form", () => {
    const sorted = sortQueue([
      entry({ id: "late", uploadedAt: "2026-06-24T10:00:00+00:00" }),
      entry({ id: "early", uploadedAt: "2026-06-24T18:30:00.5+09:00" }),
    ]);
    expect(sorted.map((e) => e.id)).toEqual(["early", "late"]);
  });

  it("falls back to the id so the order never changes between reloads", () => {
    const sorted = sortQueue([entry({ id: "b" }), entry({ id: "a" }), entry({ id: "c" })]);
    expect(sorted.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(sortQueue([...sorted].reverse()).map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("does not modify its input", () => {
    const input = [entry({ id: "b" }), entry({ id: "a" })];
    sortQueue(input);
    expect(input.map((e) => e.id)).toEqual(["b", "a"]);
  });

  it("puts an entry with an unreadable time first instead of throwing", () => {
    const sorted = sortQueue([entry({ id: "ok" }), entry({ id: "bad", uploadedAt: "" })]);
    expect(sorted.map((e) => e.id)).toEqual(["bad", "ok"]);
  });
});

describe("pickCurrentIndex", () => {
  const queue = [
    { id: A, uploadId: "up-1" },
    { id: B, uploadId: "up-2" },
    { id: C, uploadId: "up-2" },
  ];

  it("shows the first receipt when nothing is asked for", () => {
    expect(pickCurrentIndex(queue, { expenseId: null, uploadId: null })).toBe(0);
  });

  it("shows the requested receipt", () => {
    expect(pickCurrentIndex(queue, { expenseId: C, uploadId: null })).toBe(2);
  });

  it("shows the first waiting receipt of the requested upload", () => {
    expect(pickCurrentIndex(queue, { expenseId: null, uploadId: "up-2" })).toBe(1);
  });

  it("prefers ?expense= to ?upload=", () => {
    expect(pickCurrentIndex(queue, { expenseId: C, uploadId: "up-1" })).toBe(2);
  });

  it("falls back to the upload when the requested receipt is not in the queue", () => {
    expect(pickCurrentIndex(queue, { expenseId: "gone", uploadId: "up-2" })).toBe(1);
  });

  it("falls back to the first receipt when neither is in the queue (confirmed, someone else's, deleted)", () => {
    expect(pickCurrentIndex(queue, { expenseId: "gone", uploadId: "also-gone" })).toBe(0);
  });

  it("returns -1 for an empty queue", () => {
    expect(pickCurrentIndex([], { expenseId: A, uploadId: B })).toBe(-1);
  });
});

describe("nextIndex", () => {
  it("moves forward and wraps from the last receipt to the first", () => {
    expect(nextIndex(3, 0)).toBe(1);
    expect(nextIndex(3, 1)).toBe(2);
    expect(nextIndex(3, 2)).toBe(0);
  });

  it("has no next receipt when this is the only one", () => {
    expect(nextIndex(1, 0)).toBeNull();
    expect(nextIndex(0, 0)).toBeNull();
  });
});

describe("circledNumber", () => {
  it.each([
    [1, "①"],
    [3, "③"],
    [20, "⑳"],
    [21, "㉑"],
    [35, "㉟"],
    [36, "㊱"],
    [50, "㊿"],
    [51, "51"],
    [0, "0"],
  ])("writes %i as %s", (n, expected) => {
    expect(circledNumber(n)).toBe(expected);
  });
});

describe("queueLabels", () => {
  it("is the plain file name for a file with one receipt", () => {
    expect(queueLabels([entry({ id: "1", uploadId: "u1", fileName: "IMG_4021.jpg" })])).toEqual(["IMG_4021.jpg"]);
  });

  it("numbers the receipts of a file that holds several", () => {
    expect(
      queueLabels([
        entry({ id: "1", uploadId: "u1", fileName: "scan.pdf", indexInFile: 0 }),
        entry({ id: "2", uploadId: "u1", fileName: "scan.pdf", indexInFile: 1 }),
        entry({ id: "3", uploadId: "u2", fileName: "IMG_1.jpg" }),
      ]),
    ).toEqual(["scan.pdf（1枚目）", "scan.pdf（2枚目）", "IMG_1.jpg"]);
  });

  it("numbers a remaining receipt whose siblings are already done", () => {
    expect(queueLabels([entry({ id: "2", uploadId: "u1", fileName: "scan.pdf", indexInFile: 1 })])).toEqual([
      "scan.pdf（2枚目）",
    ]);
  });

  it("does not group receipts that have no upload", () => {
    expect(
      queueLabels([
        entry({ id: "1", uploadId: null, fileName: "ファイルなし" }),
        entry({ id: "2", uploadId: null, fileName: "ファイルなし" }),
      ]),
    ).toEqual(["ファイルなし", "ファイルなし"]);
  });
});

describe("reviewHref", () => {
  it("links to one receipt, or to the screen itself", () => {
    expect(reviewHref(A)).toBe(`/upload/review?expense=${A}`);
    expect(reviewHref(null)).toBe("/upload/review");
  });
});
