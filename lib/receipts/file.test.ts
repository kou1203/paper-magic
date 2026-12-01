import { describe, expect, it } from "vitest";
import { MAX_IMAGE_BYTES, MAX_PDF_PAGES, ReceiptFileError, detectReceiptMediaType, estimatePdfPages } from "./file";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

/** A minimal uncompressed PDF body with `pages` page objects in one page tree. */
const pdf = (pages: number) =>
  bytes(
    [
      "%PDF-1.7",
      `1 0 obj << /Type /Pages /Kids [] /Count ${pages} >> endobj`,
      ...Array.from({ length: pages }, (_, i) => `${i + 2} 0 obj << /Type /Page /Parent 1 0 R >> endobj`),
      "%%EOF",
    ].join("\n"),
  );

describe("detectReceiptMediaType", () => {
  it("identifies JPEG, PNG and PDF by their bytes, not their name", () => {
    expect(detectReceiptMediaType(new Uint8Array([0xff, 0xd8, 0xff, 0xe1]), "image")).toBe("image/jpeg");
    expect(detectReceiptMediaType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image")).toBe("image/png");
    expect(detectReceiptMediaType(pdf(1), "pdf")).toBe("application/pdf");
  });

  it("rejects bytes that do not match the upload kind", () => {
    expect(() => detectReceiptMediaType(pdf(1), "image")).toThrow(ReceiptFileError);
    expect(() => detectReceiptMediaType(new Uint8Array([0xff, 0xd8, 0xff]), "pdf")).toThrow(ReceiptFileError);
    expect(() => detectReceiptMediaType(bytes("GIF89a"), "image")).toThrow(ReceiptFileError);
  });

  it("rejects images over the API's 5 MB limit", () => {
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect(() => detectReceiptMediaType(big, "image")).toThrow(/5MBまで/);
  });

  it("refuses PDFs with more pages than a receipt needs, before calling the API", () => {
    expect(estimatePdfPages(pdf(3))).toBe(3);
    expect(detectReceiptMediaType(pdf(MAX_PDF_PAGES), "pdf")).toBe("application/pdf");
    expect(() => detectReceiptMediaType(pdf(MAX_PDF_PAGES + 1), "pdf")).toThrow(/ページ数が多すぎます/);
  });

  it("counts pages from the page tree when the page objects are not visible", () => {
    // Page objects inside a compressed object stream: only the tree's /Count shows.
    expect(estimatePdfPages(bytes("%PDF-1.7\n1 0 obj << /Type /Pages /Count 40 >> endobj\n2 0 obj << /Type /ObjStm >> stream ...compressed... endstream"))).toBe(40);
  });
});
