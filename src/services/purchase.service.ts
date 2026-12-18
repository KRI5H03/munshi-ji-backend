import { and, eq, sql } from "drizzle-orm";
import {
  auditLogs,
  businesses,
  contacts,
  invoices,
  items,
  ledgerEntries,
  stockMovements,
} from "../db/schema/index.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";
import { getBusiness } from "./business.service.js";
import { getContact } from "./contact.service.js";
import type { CreatePurchaseInput } from "../validators/invoice.validator.js";
import type { BillTotals, BuiltLines } from "../core/bill.js";

type ContactRow = typeof contacts.$inferSelect;
type BusinessRow = typeof businesses.$inferSelect;
type InvoiceInsert = typeof invoices.$inferInsert;

// Party must be able to sell to us.
export function assertSupplier(contact: ContactRow): void {
  if (!(contact.contactType === "supplier" || contact.contactType === "both")) {
    throw new AppError(
      400,
      "NOT_A_SUPPLIER",
      `${contact.name} is a customer, not a supplier.`,
    );
  }
}

export async function loadSupplier(
  businessId: string,
  supplierId: string,
): Promise<{ business: BusinessRow; supplier: ContactRow }> {
  const business = await getBusiness(businessId);
  const supplier = await getContact(businessId, supplierId);
  assertSupplier(supplier);
  return { business, supplier };
}

export function duplicateBillError(
  supplierName: string,
  supplierInvoiceNo: string,
): AppError {
  return new AppError(
    409,
    "DUPLICATE_SUPPLIER_BILL",
    `Bill ${supplierInvoiceNo} from ${supplierName} is already entered.`,
  );
}

// Same supplier + same bill number, still active -> refuse.
export async function assertNotDuplicate(
  tx: Tx,
  businessId: string,
  supplier: ContactRow,
  supplierInvoiceNo: string,
): Promise<void> {
  const [found] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        eq(invoices.billedToContactId, supplier.id),
        eq(invoices.supplierInvoiceNo, supplierInvoiceNo),
        eq(invoices.status, "active"),
      ),
    )
    .limit(1);
  if (found) throw duplicateBillError(supplier.name, supplierInvoiceNo);
}

type PurchaseValuesArgs = {
  businessId: string;
  userId: string;
  input: CreatePurchaseInput;
  fy: string;
  business: BusinessRow;
  supplier: ContactRow;
  built: BuiltLines;
  totals: BillTotals;
};

// Supplier goes into the billedTo* snapshot columns.
export function buildPurchaseValues(a: PurchaseValuesArgs): InvoiceInsert {
  return {
    businessId: a.businessId,
    docType: "purchase",
    fy: a.fy,
    serial: null,
    invoiceNo: null,
    supplierInvoiceNo: a.input.supplierInvoiceNo,
    date: a.input.date,
    billedToContactId: a.supplier.id,
    billedToName: a.supplier.name,
    billedToAddress: a.supplier.address,
    billedToGstin: a.supplier.gstin,
    billedToPan: a.supplier.pan,
    billedToAadhaarEncrypted: a.supplier.aadhaarEncrypted,
    billedToPhone: a.supplier.phone,
    billedToStateCode: a.supplier.stateCode,
    placeOfSupply: a.business.stateCode, // goods arrive at our firm
    grRrNo: a.input.grRrNo ?? null,
    transport: a.input.transport ?? null,
    vehicleNo: a.input.vehicleNo ?? null,
    station: a.input.station ?? null,
    // Stored only; not in taxable / GST / grand total (to confirm).
    shippingCost: a.input.shippingCost,
    transportType: a.input.transportType ?? null,
    discounts: a.built.discountSteps,
    gross: a.built.grossTotal,
    discountTotal: a.built.discountTotal,
    taxable: a.totals.taxable,
    cgst: a.totals.cgst,
    sgst: a.totals.sgst,
    igst: a.totals.igst,
    roundOff: a.totals.roundOff,
    grandTotal: a.totals.grandTotal,
    createdBy: a.userId,
  };
}

// Purchase: stock goes UP.
export async function moveStockForPurchase(
  tx: Tx,
  businessId: string,
  invoiceId: string,
  userId: string,
  inputs: { itemId: string; qty: number }[],
): Promise<void> {
  for (const line of inputs) {
    await tx.insert(stockMovements).values({
      businessId,
      itemId: line.itemId,
      invoiceId,
      qtyChange: line.qty,
      reason: "purchase",
      createdBy: userId,
    });
    await tx
      .update(items)
      .set({
        stockQty: sql`${items.stockQty} + ${line.qty}`,
        updatedAt: new Date(),
      })
      .where(and(eq(items.id, line.itemId), eq(items.businessId, businessId)));
  }
}

type PurchaseLedgerArgs = {
  businessId: string;
  userId: string;
  invoiceId: string;
  supplierInvoiceNo: string;
  contactId: string;
  date: string;
  grandTotal: number;
  shippingCost: number;
};

// Ledger CREDIT: we owe the supplier.
export async function writePurchaseLedgerAndAudit(
  tx: Tx,
  a: PurchaseLedgerArgs,
): Promise<void> {
  if (a.grandTotal > 0) {
    await tx.insert(ledgerEntries).values({
      businessId: a.businessId,
      contactId: a.contactId,
      entryType: "purchase",
      invoiceId: a.invoiceId,
      date: a.date,
      debit: 0,
      credit: a.grandTotal,
      narration: `Purchase bill ${a.supplierInvoiceNo}`,
      createdBy: a.userId,
    });
  }
  await tx.insert(auditLogs).values({
    businessId: a.businessId,
    userId: a.userId,
    tableName: "invoices",
    recordId: a.invoiceId,
    action: "create",
    newData: {
      docType: "purchase",
      supplierInvoiceNo: a.supplierInvoiceNo,
      grandTotal: a.grandTotal,
      shippingCost: a.shippingCost,
    },
  });
}
