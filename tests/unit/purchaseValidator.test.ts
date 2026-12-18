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
  lines: [{ itemId: ID, qty: 100, rate: 85000 }],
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
