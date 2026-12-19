import {
  applyStackedDiscounts,
  apportionDiscount,
  type DiscountStep,
} from "./discount.js";
import { perPieceCeil } from "./bill.js";
import { getGstRateBp } from "./gst.js";

// GST slabs a supplier's bill can carry, in basis points (5% = 500).
export const PURCHASE_GST_RATES_BP = [0, 500, 1200, 1800, 2800, 4000] as const;

export function isPurchaseGstRate(bp: number): boolean {
  return (PURCHASE_GST_RATES_BP as readonly number[]).includes(bp);
}

// gross = round half-up(qtyMilli x rate / 1000), in paise.
// BigInt: 1e8 qtyMilli x 1e8 paise is past Number's safe range.
export function purchaseLineGross(qtyMilli: number, rate: number): number {
  if (!(Number.isSafeInteger(qtyMilli) && qtyMilli > 0)) {
    throw new Error(
      `purchaseLineGross: invalid qtyMilli ${qtyMilli}. Expected a whole number > 0.`,
    );
  }
  if (!(Number.isSafeInteger(rate) && rate >= 0)) {
    throw new Error(
      `purchaseLineGross: invalid rate ${rate}. Expected a whole number >= 0.`,
    );
  }
  const gross = (BigInt(qtyMilli) * BigInt(rate) + 500n) / 1000n;
  if (gross > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`purchaseLineGross: gross too large for ${qtyMilli} x ${rate}.`);
  }
  return Number(gross);
}

type GstArgs = {
  sent?: number | undefined; // rate from the supplier's bill
  isItem: boolean;
  taxable: number; // after discount
  qtyMilli: number;
  date: string;
  supplierHasGstin: boolean;
};

// Supplier without GSTIN cannot charge GST -> 0.
// Else the sent rate wins; an item line may fall back to the garment rule.
export function resolvePurchaseGstBp(a: GstArgs): number {
  if (!a.supplierHasGstin) return 0;
  if (a.sent !== undefined) {
    if (!isPurchaseGstRate(a.sent)) {
      throw new Error(`resolvePurchaseGstBp: ${a.sent} is not a GST slab.`);
    }
    return a.sent;
  }
  if (!a.isItem) {
    throw new Error("resolvePurchaseGstBp: a raw-material line needs a GST rate.");
  }
  if (a.qtyMilli % 1000 !== 0) {
    throw new Error(`resolvePurchaseGstBp: item qty ${a.qtyMilli} is not whole pieces.`);
  }
  return getGstRateBp(perPieceCeil(a.taxable, a.qtyMilli / 1000), a.date);
}

export type PurchaseLineInput = {
  isItem: boolean;
  qtyMilli: number;
  rate: number;
  gstRateBp?: number | undefined;
};

export type PurchaseLine = {
  qtyMilli: number;
  rate: number;
  gross: number;
  discountAlloc: number;
  taxable: number;
  gstRateBp: number;
};

export type BuiltPurchaseLines = {
  lines: PurchaseLine[];
  grossTotal: number;
  discountSteps: DiscountStep[];
  discountTotal: number;
};

// Same discount steps and spreading as sale bills; GST per line.
export function buildPurchaseLines(
  inputs: PurchaseLineInput[],
  percentMillis: number[],
  date: string,
  supplierHasGstin: boolean,
): BuiltPurchaseLines {
  if (!(inputs.length > 0)) {
    throw new Error("buildPurchaseLines: no lines given.");
  }
  const grosses = inputs.map((l) => purchaseLineGross(l.qtyMilli, l.rate));
  const grossTotal = grosses.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(grossTotal)) {
    throw new Error("buildPurchaseLines: bill total too large.");
  }
  const stacked = applyStackedDiscounts(grossTotal, percentMillis);
  const allocs =
    stacked.discountTotal === 0
      ? grosses.map(() => 0)
      : apportionDiscount(grosses, stacked.discountTotal);
  const lines = inputs.map((input, i): PurchaseLine => {
    const gross = grosses[i];
    const discountAlloc = allocs[i];
    if (gross === undefined || discountAlloc === undefined) {
      throw new Error(`buildPurchaseLines: missing value at line ${i}.`);
    }
    const taxable = gross - discountAlloc;
    return {
      qtyMilli: input.qtyMilli,
      rate: input.rate,
      gross,
      discountAlloc,
      taxable,
      gstRateBp: resolvePurchaseGstBp({
        sent: input.gstRateBp,
        isItem: input.isItem,
        taxable,
        qtyMilli: input.qtyMilli,
        date,
        supplierHasGstin,
      }),
    };
  });
  return {
    lines,
    grossTotal,
    discountSteps: stacked.steps,
    discountTotal: stacked.discountTotal,
  };
}
