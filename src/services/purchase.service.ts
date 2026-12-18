import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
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
import {
  buildLines,
  computeTotals,
  type BillTotals,
  type BuiltLines,
} from "../core/bill.js";
import { getFinancialYear } from "../core/fy.js";
import { db } from "../db/connection.js";
import {
  getInvoiceDoc,
  insertLinesAndSummary,
  type InvoiceDoc,
  loadItemsForSale,
  toTaxLines,
} from "./sale.service.js";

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

function isSupplierNoClash(err: unknown): boolean {
  const e = err as { code?: unknown; constraint_name?: unknown; cause?: unknown };
  const pg = (typeof e?.code === "string" ? e : e?.cause) as
    | { code?: unknown; constraint_name?: unknown }
    | undefined;
  return (
    pg?.code === "23505" && pg?.constraint_name === "invoices_supplier_no_uq"
  );
}

export async function createPurchase(
  businessId: string,
  userId: string,
  input: CreatePurchaseInput,
): Promise<typeof invoices.$inferSelect> {
  const { business, supplier } = await loadSupplier(
    businessId,
    input.supplierContactId,
  );
  const interState = supplier.stateCode !== business.stateCode;
  const fy = getFinancialYear(input.date);
  const built = buildLines(input.lines, input.discounts, input.date);
  try {
    return await db.transaction(async (tx) => {
      await assertNotDuplicate(tx, businessId, supplier, input.supplierInvoiceNo);
      const itemMap = await loadItemsForSale(
        tx,
        businessId,
        input.lines.map((l) => l.itemId),
      );
      const totals = computeTotals(
        toTaxLines(built, input.lines, itemMap),
        interState,
      );
      const [invoice] = await tx
        .insert(invoices)
        .values(
          buildPurchaseValues({
            businessId,
            userId,
            input,
            fy,
            business,
            supplier,
            built,
            totals,
          }),
        )
        .returning();
      if (!invoice) {
        throw new Error("createPurchase: invoice insert returned no row.");
      }
      await insertLinesAndSummary(
        tx,
        businessId,
        invoice.id,
        input.lines,
        built,
        itemMap,
        totals.taxSummary,
      );
      await moveStockForPurchase(tx, businessId, invoice.id, userId, input.lines);
      await writePurchaseLedgerAndAudit(tx, {
        businessId,
        userId,
        invoiceId: invoice.id,
        supplierInvoiceNo: input.supplierInvoiceNo,
        contactId: supplier.id,
        date: input.date,
        grandTotal: totals.grandTotal,
        shippingCost: input.shippingCost,
      });
      return invoice;
    });
  } catch (err) {
    // Two saves at the same moment: the unique index is the final guard.
    if (isSupplierNoClash(err)) {
      throw duplicateBillError(supplier.name, input.supplierInvoiceNo);
    }
    throw err;
  }
}

export async function getPurchase(
  businessId: string,
  invoiceId: string,
): Promise<InvoiceDoc> {
  return getInvoiceDoc(businessId, invoiceId, "purchase");
}

// search = supplier name or supplier bill no. Newest first, max 100.
export async function listPurchases(businessId: string, search?: string) {
  const term = search?.trim() || undefined;
  if (term && term.length > 100) {
    throw new AppError(400, "SEARCH_TOO_LONG", "Search is too long.");
  }
  return db
    .select({
      id: invoices.id,
      supplierInvoiceNo: invoices.supplierInvoiceNo,
      date: invoices.date,
      billedToName: invoices.billedToName,
      grandTotal: invoices.grandTotal,
      status: invoices.status,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        eq(invoices.docType, "purchase"),
        term
          ? or(
              ilike(invoices.billedToName, `%${term}%`),
              ilike(invoices.supplierInvoiceNo, `%${term}%`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(invoices.date), desc(invoices.createdAt))
    .limit(100);
}
