import { describe, expect, it } from "vitest";
import { addFigures, fyMonths, gstRows, noFigures, parseFy, parsePeriod, yearRows, yearTable, type MonthFigures } from "../../src/core/summary.js";
import { monthRange } from "../../src/core/payments.js";

const month = (f: Partial<MonthFigures>): MonthFigures => ({ ...noFigures(), bills: 1, ...f });
const g = (n: number) => ({ cgst: n, sgst: n, igst: 0 });
const code = (f: () => unknown) => {
  try {
    f();
    return "OK";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

describe("financial year, quarters and months", () => {
  it("April to March", () => {
    const m = fyMonths("2026-27");
    expect([m.length, m[0], m[8], m[9], m[11]]).toEqual([12, "2026-04", "2026-12", "2027-01", "2027-03"]);
    expect(fyMonths("2099-00").at(-1)).toBe("2100-03");
  });
  it.each([
    ["2026-12", "2026-12-01", "2026-12-31"],
    ["q1", "2026-04-01", "2026-06-30"],
    ["q2", "2026-07-01", "2026-09-30"],
    ["q3", "2026-10-01", "2026-12-31"],
    ["q4", "2027-01-01", "2027-03-31"],
    ["year", "2026-04-01", "2027-03-31"],
  ])("%s is %s to %s", (p, from, to) => expect(parsePeriod("2026-27", p)).toMatchObject({ from, to }));
  it("February of a leap year ends on the 29th", () => {
    expect(parsePeriod("2027-28", "2028-02").to).toBe("2028-02-29");
    expect(monthRange("2027-02-10").to).toBe("2027-02-28");
  });
  it("refuses a wrong year, and a month of another year", () => {
    for (const bad of ["2026", "2026-28", "abcd-ef", "0000-01", undefined, "2026-27 "]) expect(code(() => parseFy(bad))).toBe("INVALID_YEAR");
    for (const bad of ["2026-03", "2027-04", "q5", "q0", "", undefined, "2026-13"]) expect(code(() => parsePeriod("2026-27", bad))).toBe("INVALID_PERIOD");
  });
});

describe("totals", () => {
  const data = new Map([
    ["2026-03", month({ sales: 1 })],
    ["2026-04", month({ sales: 10, collected: g(1) })],
    ["2027-03", month({ sales: 100, purchases: 7, credit: g(3) })],
    ["2027-04", noFiguresButPaid(50)],
  ]);
  function noFiguresButPaid(received: number) {
    return { ...noFigures(), received };
  }
  it("31 March and 1 April fall in different years; newest year first", () => {
    expect(yearRows(data, null, "2027-04").map((y) => [y.fy, y.sales, y.received])).toEqual([["2027-28", 0, 50], ["2026-27", 110, 0], ["2025-26", 1, 0]]);
  });
  it("a year with only carried credit is listed: this year, and the opening credit's year", () => {
    const fys = (d: Map<string, MonthFigures>, opening: string | null, now: string) => yearRows(d, opening === null ? null : { month: opening }, now).map((y) => y.fy);
    const march = new Map([["2027-03", month({ sales: 5 })]]);
    expect(fys(march, null, "2027-04")).toEqual(["2027-28", "2026-27"]);
    expect(fys(new Map(), "2026-02", "2026-06")).toEqual(["2026-27", "2025-26"]);
    expect(fys(new Map(), null, "2026-06")).toEqual([]);
  });
  it("12 months, 4 quarters and the total agree", () => {
    const t = yearTable(data, "2026-27");
    expect([t.months.length, t.quarters.length]).toEqual([12, 4]);
    expect(addFigures(t.quarters)).toEqual(t.total);
    expect(t.total).toEqual({ sales: 110, purchases: 7, received: 0, paid: 0, gstCollected: 2, gstPaid: 6 });
  });
});

describe("GST to pay: which months", () => {
  const data = new Map([
    ["2026-04", month({ credit: g(100) })],
    ["2026-06", month({ collected: g(30) })],
  ]);
  it("no opening: from the first bill's month to this month, empty months too", () => {
    const rows = gstRows(data, null, "2026-07");
    expect(rows.map((r) => [r.month, r.carriedIn.cgst, r.cash.cgst, r.carried.cgst])).toEqual([
      ["2026-04", 0, 0, 100],
      ["2026-05", 100, 0, 100],
      ["2026-06", 100, 0, 70],
      ["2026-07", 70, 0, 70],
    ]);
  });
  it("with an opening: bills before its month are not counted", () => {
    const rows = gstRows(data, { month: "2026-05", cgst: 10, sgst: 0, igst: 0 }, "2026-06");
    expect(rows.map((r) => [r.month, r.cash, r.carried.cgst])).toEqual([
      ["2026-05", { cgst: 0, sgst: 0, igst: 0 }, 10],
      ["2026-06", { cgst: 20, sgst: 30, igst: 0 }, 0],
    ]);
  });
  it("a payment alone does not start it; a later-dated bill is still shown; no data is no rows", () => {
    expect(gstRows(new Map([["2026-01", { ...noFigures(), paid: 5 }]]), null, "2026-07")).toEqual([]);
    expect(gstRows(data, null, "2026-05").at(-1)!.month).toBe("2026-06");
    expect(gstRows(new Map([["9999-11", month({})]]), null, "9999-12").map((r) => r.month)).toEqual(["9999-11", "9999-12"]);
  });
});
