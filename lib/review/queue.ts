import { z } from "zod";

/** A receipt waiting for review: what the queue list and the "next" logic need. */
export type QueueEntry = {
  id: string;
  uploadId: string | null;
  fileName: string;
  /** When the file was uploaded (ISO 8601). The first sort key. */
  uploadedAt: string;
  /** Position of the receipt within its file (a PDF can hold several). */
  indexInFile: number;
  amountJpy: number;
};

export const REVIEW_PATH = "/upload/review";

/** Link to one receipt of the queue (or to the screen's own default when there is none). */
export function reviewHref(expenseId: string | null): string {
  return expenseId ? `${REVIEW_PATH}?expense=${expenseId}` : REVIEW_PATH;
}

const uuid = z.uuid();

/** A UUID, lower-cased, or null for anything else. Used for ids that come from the URL or the browser. */
export function parseUuid(value: unknown): string | null {
  const parsed = uuid.safeParse(value);
  return parsed.success ? parsed.data.toLowerCase() : null;
}

export type ReviewParams = {
  /** `?expense=`: show this receipt. */
  expenseId: string | null;
  /** `?upload=`: show the first waiting receipt of this upload (the upload history links here). */
  uploadId: string | null;
};

/** Reads the review URL. Anything that is not a single UUID is ignored. */
export function parseReviewParams(params: Record<string, string | string[] | undefined>): ReviewParams {
  return { expenseId: parseUuid(params.expense), uploadId: parseUuid(params.upload) };
}

const fileNames = new Intl.Collator("ja", { numeric: true });

function timestamp(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * The queue in a stable order: upload time (oldest first), then file name
 * (numbers compared as numbers, so IMG_9 comes before IMG_10), then the
 * receipt's position in its file. The id breaks the last ties so reloading
 * never reshuffles the list. Files from one drop share an upload time.
 */
export function sortQueue<T extends Pick<QueueEntry, "id" | "fileName" | "uploadedAt" | "indexInFile">>(
  entries: readonly T[],
): T[] {
  return [...entries].sort(
    (a, b) =>
      timestamp(a.uploadedAt) - timestamp(b.uploadedAt) ||
      fileNames.compare(a.fileName, b.fileName) ||
      a.indexInFile - b.indexInFile ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Index of the receipt to show, or -1 when the queue is empty.
 * `?expense=` wins over `?upload=`; an id that is not in the queue (someone
 * else's, already confirmed, deleted) is not an error: it falls through to the
 * next rule, and finally to the first receipt.
 */
export function pickCurrentIndex(queue: readonly Pick<QueueEntry, "id" | "uploadId">[], params: ReviewParams): number {
  if (queue.length === 0) return -1;
  if (params.expenseId) {
    const index = queue.findIndex((entry) => entry.id === params.expenseId);
    if (index >= 0) return index;
  }
  if (params.uploadId) {
    const index = queue.findIndex((entry) => entry.uploadId === params.uploadId);
    if (index >= 0) return index;
  }
  return 0;
}

/**
 * The receipt after `index`, wrapping from the last back to the first, so a
 * skipped receipt comes round again. `null` when there is no other receipt.
 */
export function nextIndex(length: number, index: number): number | null {
  return length <= 1 ? null : (index + 1) % length;
}

/** ①②③ … for the queue; plain digits beyond ㊿. */
export function circledNumber(n: number): string {
  if (n >= 1 && n <= 20) return String.fromCodePoint(0x2460 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCodePoint(0x3251 + n - 21);
  if (n >= 36 && n <= 50) return String.fromCodePoint(0x32b1 + n - 36);
  return String(n);
}

/**
 * Name of each receipt for the list: the file name, plus "（2枚目）" when the
 * file holds more than one receipt (a PDF can), so two rows are never alike.
 */
export function queueLabels(entries: readonly Pick<QueueEntry, "uploadId" | "fileName" | "indexInFile">[]): string[] {
  const perUpload = new Map<string, number>();
  for (const entry of entries) {
    if (entry.uploadId) perUpload.set(entry.uploadId, (perUpload.get(entry.uploadId) ?? 0) + 1);
  }
  return entries.map((entry) => {
    const shared = entry.uploadId !== null && (perUpload.get(entry.uploadId) ?? 0) > 1;
    return entry.indexInFile > 0 || shared ? `${entry.fileName}（${entry.indexInFile + 1}枚目）` : entry.fileName;
  });
}
