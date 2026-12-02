import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeCsv } from "./decode";
import { parseCsvStatement } from "./parse";
import { StatementFormatError } from "./table";

const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, "__fixtures__", name)));
const utf8 = (text: string) => new TextEncoder().encode(text);

describe("decodeCsv: accepted encodings", () => {
  it("reads UTF-8, with and without a BOM", () => {
    expect(decodeCsv(utf8("日付,摘要\n")).encoding).toBe("utf-8");
    expect(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("日付,摘要\n")])).text).toBe("日付,摘要\n");
  });

  it("reads a Shift_JIS statement", () => {
    expect(decodeCsv(fixture("card-sjis.csv")).encoding).toBe("shift_jis");
  });

  it("still reads a Shift_JIS statement written entirely in half-width katakana", () => {
    const { text, encoding } = decodeCsv(fixture("card-sjis-halfwidth.csv"));
    expect(encoding).toBe("shift_jis");
    expect(text).toContain("ｾﾌﾞﾝｲﾚﾌﾞﾝ");
  });
});

describe("decodeCsv: half-width katakana Shift_JIS is not mistaken for EUC-JP", () => {
  const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
  // ﾗｸﾃﾝ = D7 B8 C3 DD, ﾌﾘｺﾐ ﾔﾏﾀﾞ = CC D8 BA D0 20 D4 CF C0 DE: every run is an even number of bytes,
  // so the file is also valid EUC-JP.
  const evenRuns = Uint8Array.from([
    ...ascii("date,description,amount\n2024-06-01,"),
    0xd7, 0xb8, 0xc3, 0xdd,
    ...ascii(",1280\n2024-06-02,"),
    0xcc, 0xd8, 0xba, 0xd0, 0x20, 0xd4, 0xcf, 0xc0, 0xde,
    ...ascii(",1000\n"),
  ]);

  it("keeps a file whose half-width runs are all even, which EUC-JP also accepts", () => {
    expect(() => new TextDecoder("euc-jp", { fatal: true }).decode(evenRuns)).not.toThrow();
    const { text, encoding } = decodeCsv(evenRuns);
    expect(encoding).toBe("shift_jis");
    expect(text).toContain("ﾗｸﾃﾝ");
    expect(text).toContain("ﾌﾘｺﾐ ﾔﾏﾀﾞ");
  });

  it("refuses, as a known ambiguous case, half-width ･ + katakana bytes that read as EUC-JP katakana", () => {
    // A5 B1 A5 B2 is both ･ｱ･ｲ in Shift_JIS and ア イ in EUC-JP; nothing in the bytes says which, so it is refused.
    const bytes = Uint8Array.from([...ascii("date,description,amount\n2024-06-01,"), 0xa5, 0xb1, 0xa5, 0xb2, ...ascii(",100\n")]);
    expect(() => new TextDecoder("euc-jp", { fatal: true }).decode(bytes)).not.toThrow();
    expect(() => decodeCsv(bytes)).toThrow(/EUC-JP/);
  });

  it("keeps half-width katakana mixed with full-width Shift_JIS text", () => {
    expect(decodeCsv(fixture("card-sjis.csv")).encoding).toBe("shift_jis");
  });
});

describe("decodeCsv: UTF-8 with a BOM", () => {
  it("refuses an invalid byte after the BOM", () => {
    const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8("date,description,amount\n2024-06-01,スターバックス 渋谷店,540\n")]);
    bytes[bytes.indexOf(0xe3) + 2] = 0xc0;
    expect(() => decodeCsv(bytes)).toThrow(/読めないバイト/);
  });
});

describe("decodeCsv: files that would turn into mojibake", () => {
  it("refuses EUC-JP that is not valid Shift_JIS", () => {
    expect(() => decodeCsv(fixture("card-eucjp-realistic.csv"))).toThrow(/EUC-JP/);
  });

  it("refuses EUC-JP that also decodes as Shift_JIS (a run of half-width katakana)", () => {
    // Guard the premise of this test: Shift_JIS really does accept these bytes.
    expect(() => new TextDecoder("shift_jis", { fatal: true }).decode(fixture("card-eucjp.csv"))).not.toThrow();
    expect(() => decodeCsv(fixture("card-eucjp.csv"))).toThrow(/EUC-JP/);
  });

  /** UTF-8 statement with one byte replaced by 0xC0: never valid in UTF-8, but a half-width katakana in Shift_JIS. */
  function damagedUtf8(): Uint8Array {
    const good = utf8("date,description,amount\n2024-06-01,コンビニ ストア,1280\n2024-06-02,コンビニ ストア,100\n2024-06-03,ストア コンビニ,540\n");
    const damaged = Uint8Array.from(good);
    damaged[damaged.indexOf(0xe3) + 2] = 0xc0;
    return damaged;
  }

  it("refuses UTF-8 with one invalid byte instead of reading it as Shift_JIS", () => {
    const damaged = damagedUtf8();
    expect(() => new TextDecoder("utf-8", { fatal: true }).decode(damaged)).toThrow();
    // Premise: Shift_JIS accepts these bytes, which is how the mojibake used to get through.
    expect(() => new TextDecoder("shift_jis", { fatal: true }).decode(damaged)).not.toThrow();
    expect(() => decodeCsv(damaged)).toThrow(/読めないバイト/);
  });

  it("stops the whole import, so no garbled description can reach the database", () => {
    expect(() => parseCsvStatement(damagedUtf8())).toThrow(StatementFormatError);
  });

  it("refuses gaiji (private-use characters) with a message that says so", () => {
    // 0xF040 is the first user-defined Shift_JIS character, which decodes into the private-use area.
    const bytes = Uint8Array.from([...utf8("date,description,amount\n2024-06-01,").map((b) => b), 0xf0, 0x40, ...utf8(",100\n")]);
    expect(() => decodeCsv(bytes)).toThrow(/外字/);
  });

  it("refuses bytes that are neither UTF-8, Shift_JIS nor EUC-JP", () => {
    expect(() => decodeCsv(new Uint8Array([0x64, 0x61, 0x80, 0x81, 0xff, 0xfe, 0x41]))).toThrow(StatementFormatError);
  });
});
