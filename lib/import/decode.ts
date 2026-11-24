import { StatementFormatError } from "./table";

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, i) => bytes[i] === byte);
}

/** xlsx files are ZIP archives: check the signature before handing bytes to a parser. */
export function assertXlsxSignature(bytes: Uint8Array): void {
  if (!startsWith(bytes, ZIP_SIGNATURE)) {
    throw new StatementFormatError("Excel（.xlsx）ファイルとして読み取れませんでした。");
  }
}

export type DecodedText = { text: string; encoding: "utf-8" | "shift_jis" };

/**
 * Decodes CSV bytes. UTF-8 (with or without BOM) is tried first and must be
 * valid; otherwise Shift_JIS, the usual encoding of Japanese bank exports.
 * Binary data (NUL bytes) is rejected rather than parsed as text.
 */
export function decodeCsv(bytes: Uint8Array): DecodedText {
  if (startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff])) {
    // Excel's "Unicode テキスト" export.
    throw new StatementFormatError(
      "UTF-16 のファイルには対応していません。「CSV UTF-8（コンマ区切り）」で保存し直してください。",
    );
  }
  if (bytes.includes(0)) {
    throw new StatementFormatError("CSVファイルとして読み取れませんでした（テキストではありません）。");
  }
  if (startsWith(bytes, UTF8_BOM)) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    try {
      return { text: new TextDecoder("shift_jis", { fatal: true }).decode(bytes), encoding: "shift_jis" };
    } catch {
      throw new StatementFormatError("文字コードを判別できませんでした（UTF-8 または Shift_JIS で保存してください）。");
    }
  }
}
