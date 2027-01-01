import { and, asc, count, desc, eq, getTableColumns, ilike, or, sql } from "drizzle-orm";
import { likePattern, type ListQuery } from "../core/paging.js";
import {
  auditLogs,
  businesses,
  contacts,
  firmBanks,
  invoices,
  invoiceTaxSummary,
  items,
  ledgerEntries,
  payments,
  purchaseLines,
  stockMovements,
} from "../db/schema/index.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";
import { getBusiness } from "./business.service.js";
import { getContact } from "./contact.service.js";
import { assertSide, lockPartyForBill } from "./party-side.service.js";
import type {
  CancelPurchaseInput,
  CreatePurchaseInput,
  PurchaseLineInput,
} from "../validators/invoice.validator.js";
import { UUID_PATTERN } from "../utils/jwt.js";
import { computeTotals, type BillTotals } from "../core/bill.js";
import {
  buildPurchaseLines,
  type BuiltPurchaseLines,
} from "../core/purchase.js";
import { getFinancialYear } from "../core/fy.js";
import { purchaseState } from "../core/payments.js";
import { itemLabel } from "../core/itemLabel.js";
import { db } from "../db/connection.js";
import { loadItemsForSale } from "./sale.service.js";
import { assertNotBeforeOpening } from "./opening.service.js";
import { billMovedStock, returnStock } from "./stock-return.js";
import {
  activePurchasePayment,
  assertNotFuture,
  insertPurchasePayment,
} from "./payment.service.js";

type ContactRow = typeof contacts.$inferSelect;
type BusinessRow = typeof businesses.$inferSelect;
type InvoiceInsert = typeof invoices.$inferInsert;
type ItemRow = typeof items.$inferSelect;
type PurchaseLineRow = Omit<
  typeof purchaseLines.$inferInsert,
  "businessId" | "invoiceId" | "itemId"
> & { itemId: string | null };

export async function loadSupplier(
  businessId: string,
  supplierId: string,
): Promise<{ business: BusinessRow; supplier: ContactRow }> {
  const business = await getBusiness(businessId);
  const supplier = await getContact(businessId, supplierId);
  assertSide(supplier, "supplier");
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
  built: BuiltPurchaseLines;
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

// A blank or missing GSTIN means an unregistered supplier.
export function hasGstin(contact: { gstin: string | null }): boolean {
  return (contact.gstin ?? "").trim() !== "";
}

// Item lines take description/HSN/unit from the item; free lines bring their own.
export function toPurchaseLineRows(
  inputs: PurchaseLineInput[],
  built: BuiltPurchaseLines,
  itemMap: Map<string, ItemRow>,
): PurchaseLineRow[] {
  return inputs.map((input, i) => {
    const line = built.lines[i];
    if (!line) throw new Error(`toPurchaseLineRows: missing line ${i}.`);
    const money = {
      lineNo: i + 1,
      qtyMilli: line.qtyMilli,
      rate: line.rate,
      gross: line.gross,
      discountAlloc: line.discountAlloc,
      taxable: line.taxable,
      gstRateBp: line.gstRateBp,
    };
    if (input.kind === "free") {
      return {
        ...money,
        itemId: null,
        description: input.description,
        hsnCode: input.hsnCode,
        designNo: null,
        unit: input.unit,
      };
    }
    const item = itemMap.get(input.itemId);
    if (!item) throw new Error(`toPurchaseLineRows: item missing at line ${i}.`);
    return {
      ...money,
      itemId: item.id,
      description: item.description,
      hsnCode: item.hsnCode,
      designNo: item.designNo,
      unit: item.unit,
    };
  });
}

// Pieces per item, from item lines only (free lines have no stock).
export function stockLines(
  rows: { itemId: string | null; qtyMilli: number }[],
): { itemId: string; qty: number }[] {
  const out: { itemId: string; qty: number }[] = [];
  for (const r of rows) {
    if (r.itemId === null) continue;
    if (r.qtyMilli % 1000 !== 0) {
      throw new Error(`stockLines: item qty ${r.qtyMilli} is not whole pieces.`);
    }
    out.push({ itemId: r.itemId, qty: r.qtyMilli / 1000 });
  }
  return out;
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
  const built = buildPurchaseLines(
    input.lines.map((l) => ({
      isItem: l.kind === "item",
      qtyMilli: l.qtyMilli,
      rate: l.rate,
      gstRateBp: l.gstRateBp,
    })),
    input.discounts,
    input.date,
    hasGstin(supplier),
  );
  if (input.paid) assertNotFuture(input.date);
  try {
    return await db.transaction(async (tx) => {
      await lockPartyForBill(tx, businessId, supplier.id, "supplier");
      await assertNotDuplicate(tx, businessId, supplier, input.supplierInvoiceNo);
      const itemIds = input.lines.flatMap((l) =>
        l.kind === "item" ? [l.itemId] : [],
      );
      const itemMap =
        itemIds.length > 0
          ? await loadItemsForSale(tx, businessId, itemIds)
          : new Map<string, ItemRow>();
      const rows = toPurchaseLineRows(input.lines, built, itemMap);
      const totals = computeTotals(
        rows.map((r) => ({
          hsnCode: r.hsnCode,
          gstRateBp: r.gstRateBp,
          taxable: r.taxable,
        })),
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
      await assertNotBeforeOpening(tx, { businessId, contactId: supplier.id, side: "supplier", date: input.date, what: "Bill" });
      await tx
        .insert(purchaseLines)
        .values(rows.map((r) => ({ ...r, businessId, invoiceId: invoice.id })));
      await tx
        .insert(invoiceTaxSummary)
        .values(
          totals.taxSummary.map((r) => ({
            businessId,
            invoiceId: invoice.id,
            ...r,
          })),
        );
      if (business.trackStock) {
        await moveStockForPurchase(tx, businessId, invoice.id, userId, stockLines(rows));
      }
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
      // Paid on the form: one payment for the full bill, dated the bill date.
      if (input.paid && invoice.grandTotal > 0) {
        await insertPurchasePayment(tx, businessId, userId, invoice, {
          date: input.date,
          mode: input.paid.mode,
          bankId: input.paid.bankId,
        });
      }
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

export type PurchaseDoc = {
  invoice: typeof invoices.$inferSelect;
  lines: (typeof purchaseLines.$inferSelect)[];
  taxSummary: (typeof invoiceTaxSummary.$inferSelect)[];
  stockMoved: boolean; // false for raw material only, or saved with stock tracking off
  /** The active payment if paid, else the latest cancelled one, else null. */
  payment: (typeof payments.$inferSelect & { bankName: string | null }) | null;
};

export async function getPurchase(
  businessId: string,
  invoiceId: string,
): Promise<PurchaseDoc> {
  if (!UUID_PATTERN.test(invoiceId)) {
    throw new AppError(400, "INVALID_ID", "Invalid invoice id.");
  }
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.id, invoiceId),
        eq(invoices.businessId, businessId),
        eq(invoices.docType, "purchase"),
      ),
    )
    .limit(1);
  if (!invoice) {
    throw new AppError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
  }
  const lines = await db
    .select()
    .from(purchaseLines)
    .where(
      and(
        eq(purchaseLines.invoiceId, invoiceId),
        eq(purchaseLines.businessId, businessId),
      ),
    )
    .orderBy(asc(purchaseLines.lineNo));
  const taxSummary = await db
    .select()
    .from(invoiceTaxSummary)
    .where(
      and(
        eq(invoiceTaxSummary.invoiceId, invoiceId),
        eq(invoiceTaxSummary.businessId, businessId),
      ),
    )
    .orderBy(asc(invoiceTaxSummary.hsnCode));
  const [payment] = await db
    .select({ ...getTableColumns(payments), bankName: firmBanks.name })
    .from(payments)
    .leftJoin(firmBanks, eq(firmBanks.id, payments.bankId))
    .where(and(eq(payments.invoiceId, invoiceId), eq(payments.businessId, businessId)))
    .orderBy(sql`${payments.status} = 'active' desc`, desc(payments.createdAt))
    .limit(1);
  return { invoice, lines, taxSummary, payment: payment ?? null, stockMoved: await billMovedStock(businessId, invoiceId) };
}

/**
 * Purchases list: search (supplier name or supplier bill no.) and sort run over every purchase.
 * `state` is paid, unpaid or cancelled, by the same rule as the party page.
 */
export async function listPurchases(businessId: string, q: ListQuery) {
  const where = and(
    eq(invoices.businessId, businessId),
    eq(invoices.docType, "purchase"),
    q.search
      ? or(ilike(invoices.billedToName, likePattern(q.search)), ilike(invoices.supplierInvoiceNo, likePattern(q.search)))
      : undefined,
  );
  const dir = q.order === "oldest" ? asc : desc;
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        id: invoices.id,
        supplierInvoiceNo: invoices.supplierInvoiceNo,
        date: invoices.date,
        billedToContactId: invoices.billedToContactId,
        billedToName: invoices.billedToName,
        grandTotal: invoices.grandTotal,
        status: invoices.status,
        paymentId: payments.id,
      })
      .from(invoices)
      // At most one row: a purchase can have only one active payment (unique index).
      .leftJoin(payments, and(eq(payments.invoiceId, invoices.id), eq(payments.direction, "paid"), eq(payments.status, "active")))
      .where(where)
      .orderBy(dir(invoices.date), dir(invoices.createdAt), dir(invoices.id))
      .limit(q.paging.pageSize)
      .offset(q.paging.offset),
    db.select({ n: count() }).from(invoices).where(where),
  ]);
  return {
    rows: rows.map(({ paymentId, ...r }) => ({ ...r, state: purchaseState(r.status === "cancelled", r.grandTotal, paymentId !== null) })),
    page: q.paging.page,
    pageSize: q.paging.pageSize,
    total: counted?.n ?? 0,
  };
}

// Total qty per item (an item may appear on several lines).
export function qtyByItem(
  lines: { itemId: string; qty: number }[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) out.set(l.itemId, (out.get(l.itemId) ?? 0) + l.qty);
  return out;
}

// Undoing a purchase must not push any stock below 0.
export function assertCanRemove(
  needed: Map<string, number>,
  stock: Map<string, { stockQty: number; designNo: string | null; description: string }>,
): void {
  for (const [itemId, qty] of needed) {
    const item = stock.get(itemId);
    if (!item) throw new Error(`assertCanRemove: item ${itemId} not loaded.`);
    if (item.stockQty < qty) {
      throw new AppError(
        409,
        "INSUFFICIENT_STOCK",
        `Cannot cancel: only ${item.stockQty} of ${itemLabel(item)} left, but this bill added ${qty}.`,
      );
    }
  }
}

export async function cancelPurchase(
  businessId: string,
  userId: string,
  invoiceId: string,
  input: CancelPurchaseInput,
): Promise<typeof invoices.$inferSelect> {
  if (!UUID_PATTERN.test(invoiceId)) {
    throw new AppError(400, "INVALID_ID", "Invalid invoice id.");
  }
  // Read before the transaction: inside it, this would need a second connection.
  const { trackStock } = await getBusiness(businessId);
  return db.transaction(async (tx) => {
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.id, invoiceId),
          eq(invoices.businessId, businessId),
          eq(invoices.docType, "purchase"),
        ),
      )
      .for("update");
    if (!invoice) {
      throw new AppError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
    }
    if (invoice.status === "cancelled") {
      throw new AppError(
        409,
        "ALREADY_CANCELLED",
        `Bill ${invoice.supplierInvoiceNo} is already cancelled.`,
      );
    }
    // A paid bill cannot be cancelled: the owner cancels its payment first.
    if (await activePurchasePayment(tx, businessId, invoiceId)) {
      throw new AppError(
        409,
        "PURCHASE_PAID",
        `Bill ${invoice.supplierInvoiceNo} is paid. Cancel its payment first.`,
      );
    }
    // Stock ON: refuse when some of the pieces are already sold. Stock OFF: take back what is
    // left, stop at 0, and write the shortfall in the audit log.
    const stockShortfall = await returnStock(tx, { businessId, userId, invoiceId }, (moved, locked) => {
      if (!trackStock) return;
      assertCanRemove(
        qtyByItem(moved.map((m) => ({ itemId: m.itemId, qty: m.qtyChange }))),
        new Map(locked.map((r) => [r.id, r])),
      );
    });
    if (invoice.grandTotal > 0) {
      await tx.insert(ledgerEntries).values({
        businessId,
        contactId: invoice.billedToContactId,
        entryType: "cancel",
        invoiceId,
        date: invoice.date,
        debit: invoice.grandTotal,
        credit: 0,
        narration: `Cancelled purchase bill ${invoice.supplierInvoiceNo}`,
        createdBy: userId,
      });
    }
    const [row] = await tx
      .update(invoices)
      .set({
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledBy: userId,
        cancelReason: input.reason,
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.businessId, businessId)))
      .returning();
    if (!row) throw new Error("cancelPurchase: update returned no row.");
    await tx.insert(auditLogs).values({
      businessId,
      userId,
      tableName: "invoices",
      recordId: invoiceId,
      action: "cancel",
      oldData: { status: "active" },
      newData: {
        status: "cancelled",
        reason: input.reason,
        ...(stockShortfall.length > 0 ? { stockShortfall } : {}),
      },
    });
    return row;
  });
}
