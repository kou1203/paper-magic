export class ReceiptFileError extends Error {}

export type ReceiptMediaType = "image/jpeg" | "image/png" | "application/pdf";

/** The Claude API accepts images up to 5 MB each. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Pages read from one PDF. Each page costs thousands of input tokens; a
 * receipt PDF has one or a few, so anything longer is refused before the API.
 */
export const MAX_PDF_PAGES = 10;

/**
 * Page count of a PDF, estimated without a parser: the larger of the page
 * objects found (`/Type /Page`) and the page-tree counts (`/Count N`). Page
 * objects inside compressed object streams are invisible here, so this can
 * undercount; the API's own page limit still applies.
 */
export function estimatePdfPages(bytes: Uint8Array): number {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const pageObjects = text.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  let treeCount = 0;
  for (const match of text.matchAll(/\/Count\s+(\d{1,7})/g)) treeCount = Math.max(treeCount, Number(match[1]));
  return Math.max(pageObjects, treeCount);
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  return signature.every((byte, i) => bytes[i] === byte);
}

/**
 * Media type from the file's own bytes (magic numbers), never from its name or
 * the type the browser declared. Throws for anything that is not a JPEG, PNG
 * or PDF, or for an image too large for the API.
 */
export function detectReceiptMediaType(bytes: Uint8Array, kind: "pdf" | "image"): ReceiptMediaType {
  let mediaType: ReceiptMediaType | null = null;
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) mediaType = "image/jpeg";
  else if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) mediaType = "image/png";
  else if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) mediaType = "application/pdf"; // %PDF-

  const expected = kind === "pdf" ? mediaType === "application/pdf" : mediaType === "image/jpeg" || mediaType === "image/png";
  if (!mediaType || !expected) {
    throw new ReceiptFileError(
      kind === "pdf" ? "PDFファイルとして読み取れませんでした。" : "JPEG・PNG画像として読み取れませんでした。",
    );
  }
  if (mediaType !== "application/pdf" && bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new ReceiptFileError("画像が大きすぎます（5MBまで）。解像度を下げて保存し直してください。");
  }
  if (mediaType === "application/pdf" && estimatePdfPages(bytes) > MAX_PDF_PAGES) {
    throw new ReceiptFileError(`PDFのページ数が多すぎます（${MAX_PDF_PAGES}ページまで）。レシートのページだけを保存し直してください。`);
  }
  return mediaType;
}
