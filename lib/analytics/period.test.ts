import { describe, expect, it } from "vitest";
import {
  currentYear,
  formatPeriod,
  formatPeriodParam,
  parseReportPeriod,
  periodMonths,
  periodOptions,
  previousYearPeriod,
  yearsOf,
} from "./period";

describe("parseReportPeriod", () => {
  it("reads a whole year and both halves", () => {
    expect(parseReportPeriod("2024")).toEqual({ year: 2024, kind: "year" });
    expect(parseReportPeriod("2024-H1")).toEqual({ year: 2024, kind: "h1" });
    expect(parseReportPeriod("2024-H2")).toEqual({ year: 2024, kind: "h2" });
  });

  it("accepts the edges of the supported years", () => {
    expect(parseReportPeriod("2000")).toEqual({ year: 2000, kind: "year" });
    expect(parseReportPeriod("2099-H2")).toEqual({ year: 2099, kind: "h2" });
  });

  it.each([
    "",
    "24",
    "20244",
    "2024-",
    "2024-H0",
    "2024-H3",
    "2024-h1",
    "2024-06",
    "2024-H1-H2",
    " 2024",
    "2024 ",
    "1999",
    "2100",
    "abc",
    "<script>",
  ])("rejects %j", (value) => {
    expect(parseReportPeriod(value)).toBeNull();
  });

  it("rejects values that are not a single string", () => {
    expect(parseReportPeriod(undefined)).toBeNull();
    expect(parseReportPeriod(null)).toBeNull();
    expect(parseReportPeriod(2024)).toBeNull();
    expect(parseReportPeriod(["2024", "2023"])).toBeNull();
  });

  it("round-trips through formatPeriodParam", () => {
    for (const value of ["2024", "2024-H1", "2024-H2", "2000", "2099-H1"]) {
      const period = parseReportPeriod(value);
      expect(period && formatPeriodParam(period)).toBe(value);
    }
  });
});

describe("formatPeriod", () => {
  it("names the year and the part of it", () => {
    expect(formatPeriod({ year: 2024, kind: "year" })).toBe("2024年通年");
    expect(formatPeriod({ year: 2026, kind: "h1" })).toBe("2026年上半期");
    expect(formatPeriod({ year: 2026, kind: "h2" })).toBe("2026年下半期");
  });
});

describe("periodMonths", () => {
  it("lists January to June for the first half", () => {
    expect(periodMonths({ year: 2024, kind: "h1" })).toEqual([
      "2024-01",
      "2024-02",
      "2024-03",
      "2024-04",
      "2024-05",
      "2024-06",
    ]);
  });

  it("lists July to December for the second half", () => {
    expect(periodMonths({ year: 2024, kind: "h2" })).toEqual([
      "2024-07",
      "2024-08",
      "2024-09",
      "2024-10",
      "2024-11",
      "2024-12",
    ]);
  });

  it("lists all twelve months of a whole year, oldest first", () => {
    const months = periodMonths({ year: 2024, kind: "year" });
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2024-01");
    expect(months[11]).toBe("2024-12");
    expect([...months].sort()).toEqual(months);
  });

  it("is the halves joined, so the halves never overlap or leave a gap", () => {
    expect([...periodMonths({ year: 2025, kind: "h1" }), ...periodMonths({ year: 2025, kind: "h2" })]).toEqual(
      periodMonths({ year: 2025, kind: "year" }),
    );
  });

  it("rejects years outside the supported range", () => {
    expect(() => periodMonths({ year: 1999, kind: "year" })).toThrow(RangeError);
    expect(() => periodMonths({ year: 2100, kind: "h1" })).toThrow(RangeError);
    expect(() => periodMonths({ year: 2024.5, kind: "h1" })).toThrow(RangeError);
  });
});

describe("previousYearPeriod", () => {
  it("keeps the part of the year and moves back one year", () => {
    expect(previousYearPeriod({ year: 2024, kind: "h2" })).toEqual({ year: 2023, kind: "h2" });
    expect(previousYearPeriod({ year: 2024, kind: "year" })).toEqual({ year: 2023, kind: "year" });
  });

  it("has none at the start of the supported range", () => {
    expect(previousYearPeriod({ year: 2000, kind: "year" })).toBeNull();
    expect(previousYearPeriod({ year: 2001, kind: "h1" })).toEqual({ year: 2000, kind: "h1" });
  });
});

describe("currentYear", () => {
  it("uses Japan time, not UTC", () => {
    // 2024-12-31 16:00 UTC is already 2025-01-01 in Tokyo.
    expect(currentYear(new Date("2024-12-31T16:00:00Z"))).toBe(2025);
    expect(currentYear(new Date("2024-12-31T14:59:00Z"))).toBe(2024);
  });
});

describe("yearsOf", () => {
  it("lists each year once, newest first", () => {
    expect(yearsOf(["2023-03-01", "2024-12-01", "2024-01-01", "2022-07-01", "2023-04-01"])).toEqual([
      2024, 2023, 2022,
    ]);
  });

  it("ignores missing and malformed month keys", () => {
    expect(yearsOf([null, "", "abc", "99-01-01", "1999-12-01", "2024-06-01"])).toEqual([2024]);
  });

  it("is empty without data", () => {
    expect(yearsOf([])).toEqual([]);
  });
});

describe("periodOptions", () => {
  it("offers 通年, 上半期 and 下半期 for each year, newest year first", () => {
    const options = periodOptions([2024, 2023], { year: 2024, kind: "year" });
    expect(options).toEqual([
      { value: "2024", label: "2024年通年" },
      { value: "2024-H1", label: "2024年上半期" },
      { value: "2024-H2", label: "2024年下半期" },
      { value: "2023", label: "2023年通年" },
      { value: "2023-H1", label: "2023年上半期" },
      { value: "2023-H2", label: "2023年下半期" },
    ]);
  });

  it("always includes the selected year, even without data", () => {
    const values = periodOptions([2024], { year: 2026, kind: "h1" }).map((o) => o.value);
    expect(values).toEqual(["2026", "2026-H1", "2026-H2", "2024", "2024-H1", "2024-H2"]);
  });

  it("falls back to the selected year alone for an account without data", () => {
    expect(periodOptions([], { year: 2026, kind: "year" }).map((o) => o.value)).toEqual([
      "2026",
      "2026-H1",
      "2026-H2",
    ]);
  });

  it("does not repeat a year that is both in the list and selected", () => {
    const values = periodOptions([2024, 2023], { year: 2023, kind: "h2" }).map((o) => o.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain("2023-H2");
  });
});
