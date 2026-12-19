import { z } from "zod";
import { UUID_PATTERN } from "../utils/jwt.js";
import { dateRules } from "../core/fy.js";
import { HSN_PATTERN } from "../core/tax.js";
import { isPurchaseGstRate } from "../core/purchase.js";

const uuid = (label: string) =>
  z.string().regex(UUID_PATTERN, `Invalid ${label}`);

const saleLine = z.object({
  itemId: uuid("item id"),
  qty: z.number().int().min(1).max(100_000),
  rate: z.number().int().min(0).max(100_000_000), // paise per piece
});

export const createSaleSchema = z.object({
  date: z.string().regex(dateRules, "Date must be YYYY-MM-DD"),
  billedToContactId: uuid("billed-to contact id"),
  shippedToContactId: uuid("shipped-to contact id").optional(),
  lines: z.array(saleLine).min(1, "Add at least one item").max(50),
  discounts: z
    .array(z.number().int().min(0).max(100_000)) // milli-percent: 4.762% = 4762
    .max(2, "At most 2 discounts")
    .default([]),
  grRrNo: z.string().trim().max(50).optional(),
  transport: z.string().trim().max(100).optional(),
  vehicleNo: z.string().trim().toUpperCase().max(20).optional(),
  station: z.string().trim().max(100).optional(),
});

export type CreateSaleInput = z.infer<typeof createSaleSchema>;

export const cancelSaleSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason").max(200),
});

export type CancelSaleInput = z.infer<typeof cancelSaleSchema>;

// GST % from the supplier's bill, in basis points: 0, 5, 12, 18, 28 or 40%.
const gstRateBp = z
  .number()
  .int()
  .refine(isPurchaseGstRate, "GST must be 0, 5, 12, 18, 28 or 40%");

const MAX_QTY_MILLI = 100_000_000; // 1,00,000 units

// (a) ITEM line: an existing item, whole pieces, stock goes up.
//     gstRateBp optional: missing -> garment rule on per-piece value.
const purchaseItemLine = z.object({
  kind: z.literal("item"),
  itemId: uuid("item id"),
  qtyMilli: z
    .number()
    .int()
    .min(1000, "Qty must be at least 1")
    .max(MAX_QTY_MILLI)
    .refine((q) => q % 1000 === 0, "Item qty must be whole pieces"),
  rate: z.number().int().min(0).max(100_000_000), // paise per piece
  gstRateBp: gstRateBp.optional(),
});

// (b) FREE line: raw material, no item, no stock. Qty to 3 decimals.
const purchaseFreeLine = z.object({
  kind: z.literal("free"),
  description: z.string().trim().min(1, "Enter a description").max(200),
  hsnCode: z.string().trim().regex(HSN_PATTERN, "HSN must be 4 to 8 digits"),
  qtyMilli: z.number().int().min(1, "Qty must be above 0").max(MAX_QTY_MILLI),
  unit: z.string().trim().toUpperCase().min(1, "Enter a unit").max(10),
  rate: z.number().int().min(0).max(100_000_000), // paise per unit
  gstRateBp,
});

const purchaseLine = z.discriminatedUnion("kind", [
  purchaseItemLine,
  purchaseFreeLine,
]);

export type PurchaseLineInput = z.infer<typeof purchaseLine>;

export const createPurchaseSchema = z.object({
  date: z.string().regex(dateRules, "Date must be YYYY-MM-DD"),
  supplierContactId: uuid("supplier contact id"),
  supplierInvoiceNo: z
    .string()
    .trim()
    .toUpperCase()
    .min(1, "Enter the supplier's bill number")
    .max(50),
  lines: z.array(purchaseLine).min(1, "Add at least one line").max(50),
  discounts: z
    .array(z.number().int().min(0).max(100_000)) // milli-percent
    .max(2, "At most 2 discounts")
    .default([]),
  // Stored only. NOT part of taxable value, GST or grand total (to confirm).
  shippingCost: z.number().int().min(0).max(100_000_000).default(0), // paise
  transportType: z.string().trim().max(50).optional(),
  grRrNo: z.string().trim().max(50).optional(),
  transport: z.string().trim().max(100).optional(),
  vehicleNo: z.string().trim().toUpperCase().max(20).optional(),
  station: z.string().trim().max(100).optional(),
  // "Paid" on the form: the bill is paid in full on the bill date. Left out = not paid.
  paid: z
    .object({ mode: z.enum(["cash", "upi", "bank", "cheque"], { message: "Choose cash, UPI, bank or cheque" }) })
    .optional(),
});

export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;

export const cancelPurchaseSchema = cancelSaleSchema;
export type CancelPurchaseInput = CancelSaleInput;
