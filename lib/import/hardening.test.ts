import ExcelJS from "exceljs";
import { createRequire } from "node:module";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeCsv } from "./decode";
import { MAX_XLSX_COLUMNS, MAX_XLSX_UNCOMPRESSED_BYTES, parseXlsxStatement } from "./parse";
import { StatementFormatError, normaliseCategory, readStatement, truncate } from "./table";
import { MAX_ZIP_ENTRIES, assertZipInflatesWithin } from "./zip";

// The JSZip copy exceljs itself loads, even if a different version is ever nested under it.
// The guard in zip.ts mirrors JSZip 3.10.x parsing rules; this differential test keeps it honest.
const fromExcelJs = createRequire(createRequire(import.meta.url).resolve("exceljs"));
const JSZip = fromExcelJs("jszip") as typeof import("jszip");

async function xlsx(build: (sheet: ExcelJS.Worksheet) => void): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  build(wb.addWorksheet("明細"));
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("xlsx limits", () => {
  it("rejects a sheet with a stray cell far below, without walking every row", async () => {
    const file = await xlsx((sheet) => {
      sheet.addRow(["日付", "摘要", "金額"]);
      sheet.addRow(["2024-06-01", "A", 100]);
      sheet.getCell("A1048576").value = "x";
    });
    const started = Date.now();
    await expect(parseXlsxStatement(file)).rejects.toThrow(/5,000行まで/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("caps the columns read per row when a stray cell sits far to the right", async () => {
    const file = await xlsx((sheet) => {
      sheet.addRow(["日付", "摘要", "金額"]);
      sheet.addRow(["2024-06-01", "A", 100]);
      sheet.getCell("XFD1").value = "x";
    });
    const parsed = await parseXlsxStatement(file);
    expect(parsed.rows).toHaveLength(1);
    expect(MAX_XLSX_COLUMNS).toBeLessThan(16384);
  });

  it("fits a full-size realistic statement (5,000 rows) within the inflate budget", async () => {
    const file = await xlsx((sheet) => {
      sheet.addRow(["利用日", "利用店名", "利用金額", "カテゴリ", "支払区分", "備考"]);
      for (let i = 0; i < 5000; i++) {
        sheet.addRow([new Date(Date.UTC(2024, i % 12, (i % 28) + 1)), `ショップ${i} オンラインストア 東京都渋谷区`, 1000 + i, "物品/EC", "1回払い", `注文番号 ${100000 + i}`]);
      }
    });
    expect(assertZipInflatesWithin(file, MAX_XLSX_UNCOMPRESSED_BYTES)).toBeLessThan(MAX_XLSX_UNCOMPRESSED_BYTES / 2);
    expect((await parseXlsxStatement(file)).rows).toHaveLength(5000);
  });

  it("measures the real inflated size of a genuine workbook", async () => {
    const file = await xlsx((sheet) => sheet.addRow(["日付", "摘要", "金額"]));
    expect(assertZipInflatesWithin(file, MAX_XLSX_UNCOMPRESSED_BYTES)).toBeGreaterThan(file.byteLength);
  });

  it("refuses a truncated archive", async () => {
    const file = await xlsx((sheet) => sheet.addRow(["日付", "摘要", "金額"]));
    expect(() => assertZipInflatesWithin(file.subarray(0, file.byteLength - 30), MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(
      StatementFormatError,
    );
  });

  it("stops a zip bomb that understates its size, without inflating it all", () => {
    // 200 MB of zeros deflates to ~200 KB; the header claims 1,000 bytes.
    const bomb = makeZip([{ name: "xl/worksheets/sheet1.xml", raw: Buffer.alloc(200 * 1024 * 1024), declared: 1000 }]);
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const started = Date.now();
    expect(() => assertZipInflatesWithin(bomb, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/大きすぎます/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("refuses an entry whose real size differs from the declared one", () => {
    const zip = makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>"), declared: 5 }]);
    expect(() => assertZipInflatesWithin(zip, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/読み取れませんでした/);
  });

  it("accepts a small honest archive and refuses too many entries", () => {
    const ok = makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }]);
    expect(assertZipInflatesWithin(ok, MAX_XLSX_UNCOMPRESSED_BYTES)).toBe(12);
    const many = makeZip(Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({ name: `f${i}`, raw: Buffer.from("x") })));
    expect(() => assertZipInflatesWithin(many, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/大きすぎます/);
  });

  // JSZip (inside exceljs) reads central headers while their signature repeats and
  // shifts offsets when the directory does not end at the EOCD. The guard must
  // refuse any layout where it could check a different set of entries than JSZip.
  const bombEntries = () => [
    { name: "a.txt", raw: Buffer.from("x") },
    { name: "xl/sharedStrings.xml", raw: Buffer.alloc(200 * 1024 * 1024, 0x20) },
  ];

  it("refuses an EOCD that under-counts its entries (hiding a bomb after the counted ones)", () => {
    const bomb = makeZip(bombEntries(), { declaredEntries: 1 });
    const started = Date.now();
    expect(() => assertZipInflatesWithin(bomb, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/読み取れませんでした/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("refuses a directory that does not end right at the EOCD", () => {
    const shifted = makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }], { gapBeforeEocd: 46 });
    expect(() => assertZipInflatesWithin(shifted, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/読み取れませんでした/);
    const understated = makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }], { directorySizeDelta: -10 });
    expect(() => assertZipInflatesWithin(understated, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/読み取れませんでした/);
  });

  it("refuses a fake EOCD signature inside the comment, but accepts an honest comment", () => {
    const honest = makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }], { comment: Buffer.from("statement") });
    expect(assertZipInflatesWithin(honest, MAX_XLSX_UNCOMPRESSED_BYTES)).toBe(12);
    const fake = Buffer.alloc(22);
    fake.writeUInt32LE(0x06054b50, 0);
    const forged = makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }], { comment: fake });
    expect(() => assertZipInflatesWithin(forged, MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(/読み取れませんでした/);
  });

  it("refuses EOCD disk numbers that would send JSZip down its ZIP64 path", () => {
    const entries = [{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }];
    for (const layout of [{ diskNumber: 0xffff }, { directoryDisk: 0xffff }, { diskNumber: 1 }]) {
      expect(() => assertZipInflatesWithin(makeZip(entries, layout), MAX_XLSX_UNCOMPRESSED_BYTES)).toThrow(
        /読み取れませんでした/,
      );
    }
  });

  // Differential check against the ZIP reader exceljs really uses: whenever the
  // guard accepts an archive, JSZip must see the same entries and inflate them
  // to exactly the total the guard measured. A new interpretation gap between
  // the two would show up here.
  it("agrees with JSZip on every archive it accepts", async () => {
    const workbook = await xlsx((sheet) => {
      sheet.addRow(["日付", "摘要", "金額"]);
      sheet.addRow(["2024-06-01", "カフェ", 480]);
    });
    const archives: Uint8Array[] = [
      workbook,
      makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }]),
      makeZip([{ name: "a.xml", raw: Buffer.from("<a>hello</a>") }], { comment: Buffer.from("statement") }),
      makeZip([
        { name: "a.xml", raw: Buffer.from("<a>hello</a>") },
        { name: "b.xml", raw: Buffer.alloc(64 * 1024, 0x20) },
      ]),
    ];
    for (const archive of archives) {
      const total = assertZipInflatesWithin(archive, MAX_XLSX_UNCOMPRESSED_BYTES);
      const zip = await JSZip.loadAsync(archive);
      const files = Object.values(zip.files).filter((file) => !file.dir);
      const sizes = await Promise.all(files.map(async (file) => (await file.async("uint8array")).byteLength));
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(total);
    }
  });
});

describe("value limits", () => {
  it("rejects amounts above the form's limit instead of failing the whole import", () => {
    const parsed = readStatement([
      ["date", "description", "amount"],
      ["2024-06-01", "OK", "1,000,000,000"],
      ["2024-06-02", "typo", "3,000,000,000"],
      ["2024-06-03", "refund typo", "-3000000000"],
    ]);
    expect(parsed.rows.map((r) => r.amountJpy)).toEqual([1_000_000_000]);
    expect(parsed.errors).toEqual([
      { line: 3, reason: "金額が大きすぎます" },
      { line: 4, reason: "金額が大きすぎます" },
    ]);
  });

  it("truncates by character, never splitting an emoji", () => {
    const value = `${"a".repeat(499)}😀tail`;
    const cut = truncate(value, 500);
    expect(Array.from(cut)).toHaveLength(500);
    expect(cut.endsWith("😀")).toBe(true);
    expect(truncate("short", 500)).toBe("short");
  });

  it("normalises category names so full-width variants match the mapping", () => {
    expect(normaliseCategory(" ＳａａＳ/ソフトウェア ")).toBe("SaaS/ソフトウェア");
    const parsed = readStatement([
      ["date", "description", "amount", "category"],
      ["2024-06-01", "A", "100", "ＳａａＳ/ソフトウェア"],
    ]);
    expect(parsed.rows[0].sourceCategory).toBe("SaaS/ソフトウェア");
  });

  it("explains UTF-16 files instead of calling them binary", () => {
    expect(() => decodeCsv(new Uint8Array([0xff, 0xfe, 0x65, 0x00]))).toThrow(/UTF-16/);
  });
});

/**
 * Builds a deflate ZIP by hand; `declared` overrides the uncompressed size written in the headers.
 * `layout` forges the EOCD: a smaller entry count, a gap before it, a wrong directory size, a comment.
 */
function makeZip(
  entries: { name: string; raw: Buffer; declared?: number }[],
  layout: {
    declaredEntries?: number;
    gapBeforeEocd?: number;
    directorySizeDelta?: number;
    comment?: Buffer;
    diskNumber?: number;
    directoryDisk?: number;
  } = {},
): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = deflateRawSync(entry.raw);
    const size = entry.declared ?? entry.raw.byteLength;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.byteLength, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.byteLength, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.byteLength, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.byteLength, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.byteLength + data.byteLength;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  const count = layout.declaredEntries ?? entries.length;
  const comment = layout.comment ?? Buffer.alloc(0);
  eocd.writeUInt16LE(layout.diskNumber ?? 0, 4);
  eocd.writeUInt16LE(layout.directoryDisk ?? 0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(directory.byteLength + (layout.directorySizeDelta ?? 0), 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(comment.byteLength, 20);
  const gap = Buffer.alloc(layout.gapBeforeEocd ?? 0);
  return new Uint8Array(Buffer.concat([...locals, directory, gap, eocd, comment]));
}
