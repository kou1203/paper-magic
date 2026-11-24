import { StatementFormatError } from "./table";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50;
const EOCD_MIN_LENGTH = 22;
/** The EOCD record may be followed by a comment of up to 65,535 bytes. */
const EOCD_SEARCH_WINDOW = EOCD_MIN_LENGTH + 0xffff;

/**
 * Total uncompressed size of all entries, read from the ZIP central directory
 * without inflating anything. Lets the importer refuse zip bombs before a
 * parser expands the archive in memory. ZIP64 archives are refused: a
 * statement never needs one.
 */
export function zipUncompressedSize(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new StatementFormatError("Excel（.xlsx）ファイルとして読み取れませんでした。");

  let eocd = -1;
  const lowest = Math.max(0, bytes.byteLength - EOCD_SEARCH_WINDOW);
  for (let i = bytes.byteLength - EOCD_MIN_LENGTH; i >= lowest; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw invalid();

  const entries = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || directoryOffset === 0xffffffff) throw invalid(); // ZIP64
  if (directoryOffset + directorySize > eocd) throw invalid();

  let total = 0;
  let offset = directoryOffset;
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > eocd || view.getUint32(offset, true) !== CENTRAL_ENTRY_SIGNATURE) throw invalid();
    const uncompressed = view.getUint32(offset + 24, true);
    if (uncompressed === 0xffffffff) throw invalid(); // ZIP64
    total += uncompressed;
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return total;
}
