import { describe, expect, it } from "vitest";
import { gstTotal, settleGst, settleMonths, type Gst } from "../../src/core/gst-credit.js";

/** Rupees in, paise out. */
const g = (c: number, s: number, i: number): Gst => ({ cgst: c * 100, sgst: s * 100, igst: i * 100 });
const zero = g(0, 0, 0);

describe("GST credit, one month", () => {
  it.each([
    // the three from the owner
    ["IGST credit pays IGST, then CGST and SGST", g(300, 300, 200), g(100, 100, 0), g(0, 0, 1000), zero, g(100, 100, 200)],
    ["a small IGST credit is split in half", g(500, 500, 0), g(200, 200, 100), zero, g(250, 250, 0), zero],
    ["CGST and SGST credit pay IGST last", g(100, 100, 600), g(400, 300, 0), zero, g(0, 0, 100), zero],
    // more, worked by hand
    ["CGST needs less than half: SGST gets the rest", g(10, 90, 0), g(0, 0, 80), zero, g(0, 20, 0), zero],
    ["SGST needs less than half: CGST gets the rest", g(90, 10, 0), g(0, 0, 80), zero, g(20, 0, 0), zero],
    ["CGST credit never pays SGST", g(0, 100, 0), g(500, 0, 0), zero, g(0, 100, 0), g(500, 0, 0)],
    ["SGST credit never pays CGST", g(100, 0, 0), g(0, 500, 0), zero, g(100, 0, 0), g(0, 500, 0)],
    ["no credit: all in cash", g(5, 5, 7), zero, zero, g(5, 5, 7), zero],
    ["no sales: all carried", zero, g(5, 5, 7), g(1, 1, 1), zero, g(6, 6, 8)],
    ["CGST credit pays the IGST before SGST credit does", g(0, 0, 100), g(80, 80, 0), zero, zero, g(0, 60, 0)],
  ])("%s", (_name, collected, purchase, carriedIn, cash, carried) => {
    const m = settleGst(collected, purchase, carriedIn);
    expect([m.cash, m.carried]).toEqual([cash, carried]);
  });

  it("an odd paisa goes to CGST", () => {
    const m = settleGst(g(1, 1, 0), { cgst: 0, sgst: 0, igst: 101 }, zero);
    expect(m.used).toEqual({ cgst: 51, sgst: 50, igst: 0 });
    // SGST needs nothing, so the odd paisa does not get lost
    expect(settleGst({ cgst: 3, sgst: 0, igst: 0 }, { cgst: 0, sgst: 0, igst: 3 }, zero).used.cgst).toBe(3);
  });

  it("no paisa appears or is lost, and no credit waits while it could have paid (10,000 random months)", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const any = (): Gst => ({ cgst: rnd(50), sgst: rnd(50), igst: rnd(50) });
    for (let k = 0; k < 10_000; k++) {
      const [collected, purchase, carriedIn] = [any(), any(), any()];
      const m = settleGst(collected, purchase, carriedIn);
      expect(gstTotal(carriedIn) + gstTotal(purchase) - gstTotal(m.used)).toBe(gstTotal(m.carried));
      for (const t of ["cgst", "sgst", "igst"] as const) {
        expect(m.cash[t]).toBe(collected[t] - m.used[t]);
        expect(Math.min(m.cash[t], m.used[t], m.carried[t])).toBeGreaterThanOrEqual(0);
        expect(Math.min(m.cash[t], m.carried[t])).toBe(0);
      }
      if (gstTotal(m.cash) > 0) expect(m.carried.igst).toBe(0);
      if (m.cash.igst > 0) expect(gstTotal(m.carried)).toBe(0);
    }
  });

  it("refuses part paise and minus amounts", () => {
    expect(() => settleGst({ cgst: 0.5, sgst: 0, igst: 0 }, zero, zero)).toThrow("whole paise");
    expect(() => settleGst(zero, zero, g(-1, 0, 0))).toThrow("whole paise");
  });
});

describe("GST credit, month after month", () => {
  it("unused credit goes on, also from March to April", () => {
    const out = settleMonths(
      [
        { month: "2027-02", collected: g(10, 10, 0), purchase: g(50, 50, 0) },
        { month: "2027-03", collected: zero, purchase: zero },
        { month: "2027-04", collected: g(100, 100, 0), purchase: zero },
      ],
      g(5, 5, 0),
    );
    expect(out.map((m) => [m.month, m.carriedIn, m.cash, m.carried])).toEqual([
      ["2027-02", g(5, 5, 0), zero, g(45, 45, 0)],
      ["2027-03", g(45, 45, 0), zero, g(45, 45, 0)],
      ["2027-04", g(45, 45, 0), g(55, 55, 0), zero],
    ]);
  });
});
