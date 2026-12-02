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

const NOT_UTF8_OR_SJIS = "文字コードを判別できませんでした（UTF-8 または Shift_JIS で保存してください）。";
const EUC_JP = "EUC-JP の文字コードには対応していません。UTF-8 または Shift_JIS で保存し直してください。";
const DAMAGED_UTF8 =
  "UTF-8 として読めないバイトが含まれています。文字化けした経費を保存しないよう、取り込みを中止しました。UTF-8 で保存し直してください。";

function decodesAs(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Counts of the characters above ASCII: half-width katakana, private-use (外字) and the rest. */
function describeNonAscii(text: string): { total: number; halfwidthKana: number; privateUse: number } {
  let total = 0;
  let halfwidthKana = 0;
  let privateUse = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x80) continue;
    total++;
    if (code >= 0xff61 && code <= 0xff9f) halfwidthKana++;
    else if ((code >= 0xe000 && code <= 0xf8ff) || code === 0xfffd) privateUse++;
  }
  return { total, halfwidthKana, privateUse };
}

/**
 * A file that is mostly well-formed UTF-8 with a few stray bytes. Read as
 * Shift_JIS it would still "decode", into mojibake, so it is refused instead.
 * A real Shift_JIS file read as UTF-8 is almost all invalid bytes, so it does
 * not match.
 */
function looksLikeDamagedUtf8(bytes: Uint8Array): boolean {
  const { total, privateUse } = describeNonAscii(new TextDecoder("utf-8").decode(bytes));
  const bad = privateUse; // after a lenient decode this is U+FFFD (a real 外字 is a rare accompaniment)
  const valid = total - bad;
  return bad > 0 && valid >= 4 && bad * 5 <= valid;
}

/** Half-width katakana above this share of the non-ASCII text, in a file that also parses as EUC-JP, means EUC-JP. */
const EUC_KANA_SHARE = 0.3;

/**
 * Decodes CSV bytes. UTF-8 (with or without BOM) is tried first and must be
 * valid; otherwise Shift_JIS, the usual encoding of Japanese bank exports.
 * Binary data (NUL bytes) is rejected rather than parsed as text, and so is
 * anything that would only "decode" into mojibake: UTF-8 with stray bad bytes,
 * and EUC-JP (whose bytes are often valid Shift_JIS too, as a run of half-width
 * katakana). A file that cannot be told apart is refused rather than saved as
 * confirmed expenses with garbled descriptions.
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
  const utf8 = decodesAs(bytes, "utf-8");
  if (utf8 !== null) return { text: utf8, encoding: "utf-8" };
  if (looksLikeDamagedUtf8(bytes)) throw new StatementFormatError(DAMAGED_UTF8);

  const sjis = decodesAs(bytes, "shift_jis");
  const isEuc = decodesAs(bytes, "euc-jp") !== null;
  if (sjis === null) throw new StatementFormatError(isEuc ? EUC_JP : NOT_UTF8_OR_SJIS);

  const { total, halfwidthKana, privateUse } = describeNonAscii(sjis);
  // Gaiji or replacement characters in a bank export mean the bytes are not what we think they are.
  if (privateUse > 0) throw new StatementFormatError(isEuc ? EUC_JP : NOT_UTF8_OR_SJIS);
  if (isEuc && total > 0 && halfwidthKana / total > EUC_KANA_SHARE) throw new StatementFormatError(EUC_JP);
  return { text: sjis, encoding: "shift_jis" };
}
