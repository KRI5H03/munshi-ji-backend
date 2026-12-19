import { describe, it, expect } from "vitest";
import {
  cancelPurchaseSchema,
  createPurchaseSchema,
} from "../../src/validators/invoice.validator.js";

const ID = "9f81af99-f279-4333-9c76-9f457de778e8";
const base = {
  date: "2026-11-16",
  supplierContactId: ID,
  supplierInvoiceNo: "inv-101",
  lines: [{ kind: "item", itemId: ID, qtyMilli: 100_000, rate: 85000 }],
};

describe("createPurchaseSchema", () => {
  it("accepts a minimal bill and fills defaults", () => {
    const r = createPurchaseSchema.safeParse(base);
    expect(r.success).toBe(true);
    expect(r.data?.discounts).toEqual([]);
    expect(r.data?.shippingCost).toBe(0);
  });
  it("trims and uppercases the supplier bill number", () => {
    const r = createPurchaseSchema.parse({
      ...base,
      supplierInvoiceNo: "  sv/42-a  ",
    });
    expect(r.supplierInvoiceNo).toBe("SV/42-A");
  });
  it("needs a supplier bill number", () => {
    const { supplierInvoiceNo: _, ...rest } = base;
    expect(createPurchaseSchema.safeParse(rest).success).toBe(false);
    expect(
      createPurchaseSchema.safeParse({ ...base, supplierInvoiceNo: "   " })
        .success,
    ).toBe(false);
  });
  it("rejects a bill number over 50 chars", () => {
    expect(
      createPurchaseSchema.safeParse({
        ...base,
        supplierInvoiceNo: "A".repeat(51),
      }).success,
    ).toBe(false);
    expect(
      createPurchaseSchema.safeParse({
        ...base,
        supplierInvoiceNo: "A".repeat(50),
      }).success,
    ).toBe(true);
  });
  it("needs a valid supplier id", () => {
    expect(
      createPurchaseSchema.safeParse({ ...base, supplierContactId: "abc" })
        .success,
    ).toBe(false);
  });
  it("needs at least one line", () => {
    expect(createPurchaseSchema.safeParse({ ...base, lines: [] }).success).toBe(
      false,
    );
  });
  it("shippingCost must be whole paise >= 0", () => {
    expect(
      createPurchaseSchema.safeParse({ ...base, shippingCost: 50000 }).success,
    ).toBe(true);
    expect(
      createPurchaseSchema.safeParse({ ...base, shippingCost: -1 }).success,
    ).toBe(false);
    expect(
      createPurchaseSchema.safeParse({ ...base, shippingCost: 10.5 }).success,
    ).toBe(false);
  });
  it("transportType is optional text", () => {
    const r = createPurchaseSchema.parse({ ...base, transportType: " Road " });
    expect(r.transportType).toBe("Road");
  });
  it("rejects more than 2 discounts", () => {
    expect(
      createPurchaseSchema.safeParse({ ...base, discounts: [1, 2, 3] }).success,
    ).toBe(false);
  });
});

const free = {
  kind: "free",
  description: " Cotton fabric 58in ",
  hsnCode: "5208",
  qtyMilli: 45_500, // 45.5
  unit: " mtr ",
  rate: 12_000,
  gstRateBp: 500,
};
const withLine = (line: Record<string, unknown>) =>
  createPurchaseSchema.safeParse({ ...base, lines: [line] });

describe("purchase lines", () => {
  it("item line: GST % is optional, sent value is kept", () => {
    const r = createPurchaseSchema.parse(base);
    expect(r.lines[0]).not.toHaveProperty("gstRateBp");
    const sent = withLine({ ...base.lines[0], gstRateBp: 1200 });
    expect(sent.data?.lines[0]?.gstRateBp).toBe(1200);
  });
  it("item line: qty must be whole pieces", () => {
    expect(withLine({ ...base.lines[0], qtyMilli: 1_500 }).success).toBe(false);
    expect(withLine({ ...base.lines[0], qtyMilli: 500 }).success).toBe(false);
    expect(withLine({ ...base.lines[0], qtyMilli: 1_000 }).success).toBe(true);
  });
  it("free line: trims, uppercases the unit, keeps 3 decimals", () => {
    const r = withLine(free);
    expect(r.success).toBe(true);
    expect(r.data?.lines[0]).toEqual({
      kind: "free",
      description: "Cotton fabric 58in",
      hsnCode: "5208",
      qtyMilli: 45_500,
      unit: "MTR",
      rate: 12_000,
      gstRateBp: 500,
    });
    expect(withLine({ ...free, qtyMilli: 1 }).success).toBe(true); // 0.001
  });
  it("free line: needs description, HSN, unit and a GST %", () => {
    for (const key of ["description", "hsnCode", "unit", "gstRateBp"]) {
      const { [key]: _, ...rest } = free;
      expect(withLine(rest).success, key).toBe(false);
    }
    expect(withLine({ ...free, description: "  " }).success).toBe(false);
    expect(withLine({ ...free, description: "A".repeat(201) }).success).toBe(false);
    expect(withLine({ ...free, hsnCode: "52A8" }).success).toBe(false);
    expect(withLine({ ...free, unit: "A".repeat(11) }).success).toBe(false);
    expect(withLine({ ...free, qtyMilli: 0 }).success).toBe(false);
    expect(withLine({ ...free, qtyMilli: 45.5 }).success).toBe(false);
  });
  it("GST % must be one of the slabs", () => {
    for (const bp of [0, 500, 1200, 1800, 2800, 4000]) {
      expect(withLine({ ...free, gstRateBp: bp }).success, String(bp)).toBe(true);
    }
    for (const bp of [300, 1000, -500, 500.5]) {
      expect(withLine({ ...free, gstRateBp: bp }).success, String(bp)).toBe(false);
    }
  });
  it("needs a kind", () => {
    const { kind: _, ...rest } = free;
    expect(withLine(rest).success).toBe(false);
  });
  it("item and raw-material lines on one bill", () => {
    const r = createPurchaseSchema.safeParse({ ...base, lines: [base.lines[0], free] });
    expect(r.success).toBe(true);
  });
});

describe("cancelPurchaseSchema", () => {
  it("accepts a reason", () => {
    expect(cancelPurchaseSchema.safeParse({ reason: "Wrong bill" }).success).toBe(
      true,
    );
  });
  it("rejects empty reason", () => {
    expect(cancelPurchaseSchema.safeParse({ reason: "  " }).success).toBe(false);
    expect(cancelPurchaseSchema.safeParse({}).success).toBe(false);
  });
});
