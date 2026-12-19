import { describe, it, expect } from "vitest";
import {
  buildPurchaseLines,
  purchaseLineGross,
  resolvePurchaseGstBp,
} from "../../src/core/purchase.js";

describe("purchaseLineGross", () => {
  it("whole pieces: qty x rate", () => {
    // 100 pcs x ₹850 = ₹85,000
    expect(purchaseLineGross(100_000, 85_000)).toBe(8_500_000);
  });
  it("decimal qty: 45.5 MTR x ₹120.50 = ₹5,482.75", () => {
    expect(purchaseLineGross(45_500, 12_050)).toBe(548_275);
  });
  it("rounds half-up to the paisa", () => {
    // 0.005 x 100 paise = 0.5 paise -> 1
    expect(purchaseLineGross(5, 100)).toBe(1);
    // 0.004 x 100 = 0.4 -> 0
    expect(purchaseLineGross(4, 100)).toBe(0);
    // 1.333 KG x ₹10.01 = 1334.333 paise -> 1334
    expect(purchaseLineGross(1_333, 1_001)).toBe(1_334);
  });
  it("handles the largest qty and rate without float error", () => {
    // 1,00,000 x ₹10,00,000 = ₹1,00,00,00,00,000
    expect(purchaseLineGross(100_000_000, 100_000_000)).toBe(10_000_000_000_000);
  });
  it("rejects bad input", () => {
    expect(() => purchaseLineGross(0, 100)).toThrow();
    expect(() => purchaseLineGross(1.5, 100)).toThrow();
    expect(() => purchaseLineGross(1000, -1)).toThrow();
  });
});

describe("resolvePurchaseGstBp", () => {
  const base = {
    isItem: true,
    taxable: 8_500_000,
    qtyMilli: 100_000,
    date: "2026-11-16",
    supplierHasGstin: true,
  };
  it("the rate sent by the user wins", () => {
    expect(resolvePurchaseGstBp({ ...base, sent: 1200 })).toBe(1200);
    expect(resolvePurchaseGstBp({ ...base, sent: 0 })).toBe(0);
  });
  it("item line with no rate: garment rule on per-piece value", () => {
    // ₹850 a piece -> 5%
    expect(resolvePurchaseGstBp(base)).toBe(500);
    // ₹3,000 a piece -> 18% (after 22 Sep 2025)
    expect(resolvePurchaseGstBp({ ...base, taxable: 300_000, qtyMilli: 1_000 })).toBe(1800);
  });
  it("free line with no rate is a bug", () => {
    expect(() => resolvePurchaseGstBp({ ...base, isItem: false })).toThrow();
  });
  it("supplier with no GSTIN: always 0", () => {
    expect(resolvePurchaseGstBp({ ...base, supplierHasGstin: false, sent: 1800 })).toBe(0);
    expect(resolvePurchaseGstBp({ ...base, supplierHasGstin: false })).toBe(0);
  });
  it("refuses a rate outside the slabs", () => {
    expect(() => resolvePurchaseGstBp({ ...base, sent: 300 })).toThrow();
  });
});

describe("buildPurchaseLines", () => {
  it("mixes an item line and a raw-material line", () => {
    const r = buildPurchaseLines(
      [
        { isItem: true, qtyMilli: 10_000, rate: 85_000 }, // 10 pcs x ₹850 = ₹8,500
        { isItem: false, qtyMilli: 45_500, rate: 12_000, gstRateBp: 500 }, // 45.5 x ₹120 = ₹5,460
      ],
      [],
      "2026-11-16",
      true,
    );
    expect(r.grossTotal).toBe(1_396_000);
    expect(r.discountTotal).toBe(0);
    expect(r.lines).toEqual([
      { qtyMilli: 10_000, rate: 85_000, gross: 850_000, discountAlloc: 0, taxable: 850_000, gstRateBp: 500 },
      { qtyMilli: 45_500, rate: 12_000, gross: 546_000, discountAlloc: 0, taxable: 546_000, gstRateBp: 500 },
    ]);
  });
  it("spreads a discount across lines by gross", () => {
    // ₹1,000 + ₹3,000 gross, 10% off = ₹400: ₹100 and ₹300
    const r = buildPurchaseLines(
      [
        { isItem: false, qtyMilli: 1_000, rate: 100_000, gstRateBp: 1200 },
        { isItem: false, qtyMilli: 3_000, rate: 100_000, gstRateBp: 1800 },
      ],
      [10_000],
      "2026-11-16",
      true,
    );
    expect(r.discountTotal).toBe(40_000);
    expect(r.lines.map((l) => [l.discountAlloc, l.taxable, l.gstRateBp])).toEqual([
      [10_000, 90_000, 1200],
      [30_000, 270_000, 1800],
    ]);
  });
  it("item line without a rate uses the per-piece value AFTER discount", () => {
    // 1 pc at ₹2,600, 10% off -> ₹2,340 a piece -> 5% (not 18%)
    const r = buildPurchaseLines(
      [{ isItem: true, qtyMilli: 1_000, rate: 260_000 }],
      [10_000],
      "2026-11-16",
      true,
    );
    expect(r.lines[0]?.gstRateBp).toBe(500);
  });
  it("no GSTIN: every line at 0%", () => {
    const r = buildPurchaseLines(
      [
        { isItem: true, qtyMilli: 1_000, rate: 300_000 },
        { isItem: false, qtyMilli: 2_500, rate: 10_000, gstRateBp: 1800 },
      ],
      [],
      "2026-11-16",
      false,
    );
    expect(r.lines.map((l) => l.gstRateBp)).toEqual([0, 0]);
  });
});
