import { inflateRawSync } from "node:zlib";
import { StatementFormatError } from "./table";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const EOCD_MIN_LENGTH = 22;
/** The EOCD record may be followed by a comment of up to 65,535 bytes. */
const EOCD_SEARCH_WINDOW = EOCD_MIN_LENGTH + 0xffff;
/** An xlsx has a few dozen parts; refuse archives with absurd entry counts. */
export const MAX_ZIP_ENTRIES = 1000;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

function invalid(): StatementFormatError {
  return new StatementFormatError("Excel（.xlsx）ファイルとして読み取れませんでした。");
}

function tooLarge(): StatementFormatError {
  return new StatementFormatError("Excelファイルの中身が大きすぎます。明細のシートだけを保存し直してください。");
}

/**
 * Inflates every entry with a hard output limit and returns the real total
 * size. Sizes written in the ZIP headers are attacker-controlled, so they are
 * never trusted: a zip bomb that understates its sizes is stopped by zlib's
 * `maxOutputLength` long before a parser could expand it in memory. Entries
 * whose real size differs from the declared one are refused too, as are
 * ZIP64 archives and compression methods other than stored/deflate.
 */
export function assertZipInflatesWithin(bytes: Uint8Array, budget: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocd = -1;
  const lowest = Math.max(0, bytes.byteLength - EOCD_SEARCH_WINDOW);
  for (let i = bytes.byteLength - EOCD_MIN_LENGTH; i >= lowest; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw invalid();

  const diskNumber = view.getUint16(eocd + 4, true);
  const directoryDisk = view.getUint16(eocd + 6, true);
  const diskEntries = view.getUint16(eocd + 8, true);
  const entries = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  const commentLength = view.getUint16(eocd + 20, true);
  // Only plain single-disk archives. JSZip switches to ZIP64 (and re-reads the
  // directory location from a ZIP64 record found anywhere in the file) when
  // ANY of these EOCD fields holds its maximum value, disk numbers included.
  if (diskNumber !== 0 || directoryDisk !== 0) throw invalid();
  if (entries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw invalid(); // ZIP64
  if (entries > MAX_ZIP_ENTRIES) throw tooLarge();
  // The checks below pin the archive layout so that this function inspects
  // exactly the entries JSZip (inside exceljs) will later read. JSZip shifts
  // every offset when the directory does not end right at the EOCD, and it
  // reads central headers for as long as their signature repeats, ignoring the
  // declared count. Any slack would let a decoy directory pass here while the
  // real one (a zip bomb) is inflated by exceljs.
  if (eocd + EOCD_MIN_LENGTH + commentLength !== bytes.byteLength) throw invalid();
  if (diskEntries !== entries) throw invalid();
  if (directoryOffset + directorySize !== eocd) throw invalid();

  let total = 0;
  let offset = directoryOffset;
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > eocd || view.getUint32(offset, true) !== CENTRAL_ENTRY_SIGNATURE) throw invalid();
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const declaredSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const entryCommentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    if (compressedSize === 0xffffffff || declaredSize === 0xffffffff || localOffset === 0xffffffff) throw invalid();
    offset += 46 + nameLength + extraLength + entryCommentLength;

    // The data starts after the *local* header, whose name/extra lengths may differ.
    if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== LOCAL_HEADER_SIGNATURE) {
      throw invalid();
    }
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + compressedSize > bytes.byteLength) throw invalid();
    const data = bytes.subarray(dataStart, dataStart + compressedSize);

    const remaining = budget - total;
    let actualSize: number;
    if (method === METHOD_STORED) {
      actualSize = compressedSize;
      if (actualSize > remaining) throw tooLarge();
    } else if (method === METHOD_DEFLATE) {
      try {
        // Throws RangeError as soon as the output would pass `remaining`.
        actualSize = inflateRawSync(data, { maxOutputLength: Math.max(remaining, 1) }).byteLength;
      } catch (error) {
        if (error instanceof RangeError) throw tooLarge();
        throw invalid();
      }
    } else {
      throw invalid();
    }
    if (actualSize !== declaredSize) throw invalid();
    total += actualSize;
    if (total > budget) throw tooLarge();
  }
  // The declared count must cover the whole directory: no unchecked headers after it.
  if (offset !== eocd) throw invalid();
  return total;
}
