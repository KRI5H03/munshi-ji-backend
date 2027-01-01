import { describe, expect, it } from "vitest";
import { cutRange, financialYearRange, parseRange } from "../../src/core/statement.js";

const row = (date: string, debit: number, credit: number, type = "sale") => ({ date, debit, credit, type });

describe("statement range", () => {
  it("the financial year runs 1 April to 31 March", () => {
    expect(financialYearRange("2026-12-25")).toEqual({ from: "2026-04-01", to: "2027-03-31" });
    expect(financialYearRange("2027-03-31")).toEqual({ from: "2026-04-01", to: "2027-03-31" });
    expect(financialYearRange("2027-04-01")).toEqual({ from: "2027-04-01", to: "2028-03-31" });
  });
  it("reads from and to, fills in a missing one, refuses bad ones", () => {
    expect(parseRange({ from: "2026-10-01" }, "2026-12-25")).toEqual({ from: "2026-10-01", to: "2027-03-31" });
    expect(() => parseRange({ from: "2026-02-30" }, "2026-12-25")).toThrow("real dates");
    expect(() => parseRange({ from: "2026-12-02", to: "2026-12-01" }, "2026-12-25")).toThrow("cannot be after");
  });
  const rows = [row("2026-04-01", 500, 0, "opening"), row("2026-04-01", 100, 0), row("2026-05-01", 0, 300), row("2026-06-01", 50, 0)];
  it("an opening balance dated the first day goes in the opening row; that day's bills do not", () => {
    const r = cutRange(rows, { from: "2026-04-01", to: "2027-03-31" });
    expect(r.totals).toEqual({ opening: 500, debit: 150, credit: 300, closing: 350 });
    expect(r.rows).toHaveLength(3);
  });
  it("everything before the start date is one figure; after the end date is left out", () => {
    const r = cutRange(rows, { from: "2026-05-01", to: "2026-05-31" });
    expect(r.totals).toEqual({ opening: 600, debit: 0, credit: 300, closing: 300 });
    expect(r.rows.map((x) => x.date)).toEqual(["2026-05-01"]);
  });
  it("an opening balance inside the range is its own row", () => {
    const r = cutRange(rows, { from: "2026-03-01", to: "2026-04-30" });
    expect(r.totals).toEqual({ opening: 0, debit: 600, credit: 0, closing: 600 });
    expect(r.rows[0]!.type).toBe("opening");
  });
  it("no entries: all zero", () => {
    expect(cutRange([], { from: "2026-04-01", to: "2026-04-01" }).totals).toEqual({ opening: 0, debit: 0, credit: 0, closing: 0 });
  });
});
