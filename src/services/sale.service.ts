import {
  eq,
  inArray,
  isNull,
  and,
  sql,
  asc,
  ilike,
  or,
  desc,
  count,
} from "drizzle-orm";
import { likePattern, type ListQuery, type Page } from "../core/paging.js";
import {
  auditLogs,
  businesses,
  contacts,
  invoiceLines,
  invoices,
  invoiceTaxSummary,
  items,
  ledgerEntries,
  stockMovements,
} from "../db/schema/index.js";
import { nextSerial, type Tx } from "./counter.service.js";
import { assertNotBeforeOpening } from "./opening.service.js";
import { billMovedStock, returnStock } from "./stock-return.js";
import { AppError } from "../utils/AppError.js";
import { getBusiness } from "./business.service.js";
import { getContact } from "./contact.service.js";
import { assertSide, lockPartyForBill } from "./party-side.service.js";
import type {
  CancelSaleInput,
  CreateSaleInput,
} from "../validators/invoice.validator.js";
import {
  buildLines,
  computeTotals,
  type BillTotals,
  type BuiltLines,
} from "../core/bill.js";
import { formatInvoiceNo } from "../core/invoiceNumber.js";
import type { TaxLine, TaxSummaryRow } from "../core/tax.js";
import { getFinancialYear } from "../core/fy.js";
import { itemLabel } from "../core/itemLabel.js";
import { db } from "../db/connection.js";
import { UUID_PATTERN } from "../utils/jwt.js";

type ItemRow = typeof items.$inferSelect;
type ContactRow = typeof contacts.$inferSelect;
type BusinessRow = typeof businesses.$inferSelect;
type InvoiceInsert = typeof invoices.$inferInsert;
type InvoiceArgs = {
  businessId: string;
  userId: string;
  input: CreateSaleInput;
  fy: string;
  serial: number;
  billedTo: ContactRow;
  shippedTo: ContactRow | null;
  built: BuiltLines;
  totals: BillTotals;
};
type LedgerArgs = {
  businessId: string;
  userId: string;
  invoiceId: string;
  invoiceNo: string;
  contactId: string;
  date: string;
  grandTotal: number;
};

export async function loadItemsForSale(
  tx: Tx,
  businessId: string,
  itemsId: string[],
): Promise<Map<string, ItemRow>> {
  const uniqueIds = [...new Set(itemsId)];
  const rows = await tx
    .select()
    .from(items)
    .where(
      and(
        eq(items.businessId, businessId),
        inArray(items.id, uniqueIds),
        isNull(items.deletedAt),
      ),
    )
    // Id order, like every other stock lock (see stock-lock.ts): no deadlocks.
    .orderBy(asc(items.id))
    .for("update");
  if (!(rows.length === uniqueIds.length)) {
    throw new AppError(
      400,
      "ITEM_NOT_FOUND",
      "One or more items were not found.",
    );
  }
  const map = new Map<string, ItemRow>();
  for (const row of rows) {
    map.set(row.id, row);
  }
  return map;
}

export function checkStock(
  lines: { itemId: string; qty: number }[],
  itemMap: Map<string, ItemRow>,
): void {
  const needed = new Map<string, number>();
  for (const line of lines) {
    needed.set(line.itemId, (needed.get(line.itemId) ?? 0) + line.qty);
  }
  for (const [itemId, qty] of needed) {
    const item = itemMap.get(itemId);
    if (!item) {
      throw new Error(`checkStock: item ${itemId} not loaded.`);
    }
    if (!(item.stockQty >= qty)) {
      throw new AppError(
        400,
        "INSUFFICIENT_STOCK",
        `Only ${item.stockQty} left of ${itemLabel(item)}.`,
      );
    }
  }
}

export async function loadParties(
  businessId: string,
  billedToId: string,
  shippedToId: string | undefined,
): Promise<{
  business: BusinessRow;
  billedTo: ContactRow;
  shippedTo: ContactRow | null;
}> {
  const business = await getBusiness(businessId);
  const billedTo = await getContact(businessId, billedToId);
  assertSide(billedTo, "customer");
  const shippedTo = shippedToId
    ? await getContact(businessId, shippedToId)
    : null;
  return { business, billedTo, shippedTo };
}

export function buildInvoiceValues(a: InvoiceArgs): InvoiceInsert {
  return {
    businessId: a.businessId,
    docType: "sale",
    fy: a.fy,
    serial: a.serial,
    invoiceNo: formatInvoiceNo(a.serial, a.fy),
    date: a.input.date,
    billedToContactId: a.billedTo.id,
    billedToName: a.billedTo.name,
    billedToAddress: a.billedTo.address,
    billedToGstin: a.billedTo.gstin,
    billedToPan: a.billedTo.pan,
    billedToPhone: a.billedTo.phone,
    billedToStateCode: a.billedTo.stateCode,
    shippedToContactId: a.shippedTo?.id ?? null,
    shippedToName: a.shippedTo?.name ?? null,
    shippedToAddress: a.shippedTo?.address ?? null,
    shippedToGstin: a.shippedTo?.gstin ?? null,
    shippedToPan: a.shippedTo?.pan ?? null,
    shippedToPhone: a.shippedTo?.phone ?? null,
    shippedToStateCode: a.shippedTo?.stateCode ?? null,
    placeOfSupply: a.billedTo.stateCode,
    grRrNo: a.input.grRrNo ?? null,
    transport: a.input.transport ?? null,
    vehicleNo: a.input.vehicleNo ?? null,
    station: a.input.station ?? null,
    discounts: a.built.discountSteps,
    gross: a.built.grossTotal,
    discountTotal: a.built.discountTotal,
    taxable: a.totals.taxable,
    cgst: a.totals.cgst,
    sgst: a.totals.sgst,
    igst: a.totals.igst,
    roundOff: a.totals.roundOff,
    grandTotal: a.totals.grandTotal,
    saveKey: a.input.saveKey ?? null,
    createdBy: a.userId,
  };
}

export function toTaxLines(
  built: BuiltLines,
  inputs: { itemId: string }[],
  itemMap: Map<string, ItemRow>,
): TaxLine[] {
  return built.lines.map((line, i) => {
    const itemId = inputs[i]?.itemId;
    const item = itemId ? itemMap.get(itemId) : undefined;
    if (!item) {
      throw new Error(`toTaxLines: item missing at line ${i}.`);
    }
    return {
      hsnCode: item.hsnCode,
      gstRateBp: line.gstRateBp,
      taxable: line.taxable,
    };
  });
}

export async function insertLinesAndSummary(
  tx: Tx,
  businessId: string,
  invoiceId: string,
  inputs: { itemId: string }[],
  built: BuiltLines,
  itemMap: Map<string, ItemRow>,
  taxSummary: TaxSummaryRow[],
): Promise<void> {
  const lineRows: (typeof invoiceLines.$inferInsert)[] = [];
  for (const [i, line] of built.lines.entries()) {
    const itemId = inputs[i]?.itemId;
    const item = itemId ? itemMap.get(itemId) : undefined;
    if (!item)
      throw new Error(`insertLinesAndSummary: item missing at line ${i}.`);
    lineRows.push({
      businessId,
      invoiceId,
      lineNo: i + 1,
      itemId: item.id,
      description: item.description,
      hsnCode: item.hsnCode,
      designNo: item.designNo,
      unit: item.unit,
      qty: line.qty,
      rate: line.rate,
      gross: line.gross,
      discountAlloc: line.discountAlloc,
      taxable: line.taxable,
      gstRateBp: line.gstRateBp,
    });
  }
  await tx.insert(invoiceLines).values(lineRows);
  await tx
    .insert(invoiceTaxSummary)
    .values(taxSummary.map((r) => ({ businessId, invoiceId, ...r })));
}

export async function moveStockForSale(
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
      qtyChange: -line.qty,
      reason: "sale",
      createdBy: userId,
    });
    await tx
      .update(items)
      .set({
        stockQty: sql`${items.stockQty} - ${line.qty}`,
        updatedAt: new Date(),
      })
      .where(eq(items.id, line.itemId));
  }
}

export async function writeLedgerAndAudit(
  tx: Tx,
  a: LedgerArgs,
): Promise<void> {
  if (a.grandTotal > 0) {
    await tx.insert(ledgerEntries).values({
      businessId: a.businessId,
      contactId: a.contactId,
      entryType: "sale",
      invoiceId: a.invoiceId,
      date: a.date,
      debit: a.grandTotal,
      credit: 0,
      narration: `Sale bill ${a.invoiceNo}`,
      createdBy: a.userId,
    });
  }
  await tx.insert(auditLogs).values({
    businessId: a.businessId,
    userId: a.userId,
    tableName: "invoices",
    recordId: a.invoiceId,
    action: "create",
    newData: { invoiceNo: a.invoiceNo, grandTotal: a.grandTotal },
  });
}

type InvoiceRow = typeof invoices.$inferSelect;

/** The bill already saved from this form, if there is one. Refused when the form was changed since. */
async function savedBefore(businessId: string, input: CreateSaleInput): Promise<InvoiceRow | null> {
  if (!input.saveKey) return null;
  const [bill] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, businessId), eq(invoices.saveKey, input.saveKey)))
    .limit(1);
  if (!bill) return null;
  const lines = await db
    .select({ itemId: invoiceLines.itemId, qty: invoiceLines.qty, rate: invoiceLines.rate })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.businessId, businessId), eq(invoiceLines.invoiceId, bill.id)))
    .orderBy(asc(invoiceLines.lineNo));
  const facts = (date: string, party: string, rows: typeof lines, discounts: number[]) =>
    JSON.stringify([date, party.toLowerCase(), rows.map((l) => [l.itemId.toLowerCase(), l.qty, l.rate]), discounts]);
  const same =
    facts(bill.date, bill.billedToContactId, lines, bill.discounts.map((d) => d.percentMilli)) ===
    facts(input.date, input.billedToContactId, input.lines, input.discounts);
  if (!same) {
    throw new AppError(
      409,
      "BILL_ALREADY_SAVED",
      `This bill was already saved as ${bill.invoiceNo}, before your last changes. Open it from Bills to check it.`,
    );
  }
  return bill;
}

/** Saves a bill. Sent twice with the same saveKey (two key presses, a lost reply), it is saved once. */
export async function createSale(businessId: string, userId: string, input: CreateSaleInput): Promise<InvoiceRow> {
  const before = await savedBefore(businessId, input);
  if (before) return before;
  try {
    return await insertSale(businessId, userId, input);
  } catch (error) {
    // The other copy may have been saved a moment ago: it took the key, or the last of the stock.
    const other = await savedBefore(businessId, input);
    if (other) return other;
    throw error;
  }
}

async function insertSale(businessId: string, userId: string, input: CreateSaleInput): Promise<InvoiceRow> {
  const { business, billedTo, shippedTo } = await loadParties(
    businessId,
    input.billedToContactId,
    input.shippedToContactId,
  );
  const interState = billedTo.stateCode !== business.stateCode;
  const fy = getFinancialYear(input.date);
  const built = buildLines(input.lines, input.discounts, input.date);
  return db.transaction(async (tx) => {
    await lockPartyForBill(tx, businessId, billedTo.id, "customer");
    const itemMap = await loadItemsForSale(
      tx,
      businessId,
      input.lines.map((l) => l.itemId),
    );
    if (business.trackStock) checkStock(input.lines, itemMap);

    const totals = computeTotals(
      toTaxLines(built, input.lines, itemMap),
      interState,
    );
    const serial = await nextSerial(tx, businessId, "sale", fy);
    const [invoice] = await tx
      .insert(invoices)
      .values(
        buildInvoiceValues({
          businessId,
          userId,
          input,
          fy,
          serial,
          billedTo,
          shippedTo,
          built,
          totals,
        }),
      )
      .returning();
    if (!invoice) {
      throw new Error("createSale: invoice insert returned no row.");
    }
    await assertNotBeforeOpening(tx, { businessId, contactId: billedTo.id, side: "customer", date: input.date, what: "Bill" });
    await insertLinesAndSummary(
      tx,
      businessId,
      invoice.id,
      input.lines,
      built,
      itemMap,
      totals.taxSummary,
    );
    if (business.trackStock) await moveStockForSale(tx, businessId, invoice.id, userId, input.lines);
    await writeLedgerAndAudit(tx, {
      businessId,
      userId,
      invoiceId: invoice.id,
      invoiceNo: invoice.invoiceNo ?? "",
      contactId: billedTo.id,
      date: input.date,
      grandTotal: totals.grandTotal,
    });
    return invoice;
  });
}

export type InvoiceDoc = {
  invoice: typeof invoices.$inferSelect;
  lines: (typeof invoiceLines.$inferSelect)[];
  taxSummary: (typeof invoiceTaxSummary.$inferSelect)[];
  stockMoved: boolean; // false when it was saved with stock tracking off
};

export async function getSale(
  businessId: string,
  invoiceId: string,
): Promise<InvoiceDoc> {
  return getInvoiceDoc(businessId, invoiceId, "sale");
}

// One bill with lines and HSN table; only bills of the given docType.
export async function getInvoiceDoc(
  businessId: string,
  invoiceId: string,
  docType: "sale", // purchases read purchase_lines (purchase.service)
): Promise<InvoiceDoc> {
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
        eq(invoices.docType, docType),
      ),
    )
    .limit(1);
  if (!invoice) {
    throw new AppError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
  }
  const lines = await db
    .select()
    .from(invoiceLines)
    .where(
      and(
        eq(invoiceLines.invoiceId, invoiceId),
        eq(invoiceLines.businessId, businessId),
      ),
    )
    .orderBy(asc(invoiceLines.lineNo));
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
  return { invoice, lines, taxSummary, stockMoved: await billMovedStock(businessId, invoiceId) };
}

/** Bills list: search (customer name or bill no.) and sort run over every bill; one page comes back. */
export async function listSales(businessId: string, q: ListQuery): Promise<Page<SaleListRow>> {
  const where = and(
    eq(invoices.businessId, businessId),
    eq(invoices.docType, "sale"),
    q.search
      ? or(ilike(invoices.billedToName, likePattern(q.search)), ilike(invoices.invoiceNo, likePattern(q.search)))
      : undefined,
  );
  const dir = q.order === "oldest" ? asc : desc;
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        id: invoices.id,
        invoiceNo: invoices.invoiceNo,
        date: invoices.date,
        billedToContactId: invoices.billedToContactId,
        billedToName: invoices.billedToName,
        grandTotal: invoices.grandTotal,
        status: invoices.status,
      })
      .from(invoices)
      .where(where)
      .orderBy(dir(invoices.date), dir(invoices.serial), dir(invoices.id))
      .limit(q.paging.pageSize)
      .offset(q.paging.offset),
    db.select({ n: count() }).from(invoices).where(where),
  ]);
  return { rows, page: q.paging.page, pageSize: q.paging.pageSize, total: counted?.n ?? 0 };
}

export type SaleListRow = {
  id: string;
  invoiceNo: string | null;
  date: string;
  billedToContactId: string;
  billedToName: string;
  grandTotal: number;
  status: "active" | "cancelled";
};

/** Bills today / Sales today: active sale bills on one date, over every bill (not one page). */
export async function salesOnDay(businessId: string, date: string): Promise<{ count: number; total: number }> {
  const [row] = await db
    .select({ n: count(), total: sql<string>`coalesce(sum(${invoices.grandTotal}), 0)` })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        eq(invoices.docType, "sale"),
        eq(invoices.status, "active"),
        eq(invoices.date, date),
      ),
    );
  return { count: row?.n ?? 0, total: Number(row?.total ?? 0) };
}

export type LastRate = { itemId: string; rate: number; date: string };

/**
 * What this customer last paid for each item: the newest active sale bill with the item, by date,
 * then by time saved. Twice on that bill: the lower line. Never bought: the item is left out.
 */
export async function lastRates(businessId: string, customerId: string, itemIds: string[]): Promise<LastRate[]> {
  if (itemIds.length === 0) return [];
  return db
    .selectDistinctOn([invoiceLines.itemId], { itemId: invoiceLines.itemId, rate: invoiceLines.rate, date: invoices.date })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        eq(invoiceLines.businessId, businessId),
        eq(invoices.businessId, businessId),
        eq(invoices.docType, "sale"),
        eq(invoices.status, "active"),
        eq(invoices.billedToContactId, customerId),
        inArray(invoiceLines.itemId, itemIds),
      ),
    )
    .orderBy(invoiceLines.itemId, desc(invoices.date), desc(invoices.createdAt), desc(invoices.serial), desc(invoiceLines.lineNo));
}

export async function cancelSale(
  businessId: string,
  userId: string,
  invoiceId: string,
  input: CancelSaleInput,
): Promise<typeof invoices.$inferSelect> {
  if (!UUID_PATTERN.test(invoiceId)) {
    throw new AppError(400, "INVALID_ID", "Invalid invoice id.");
  }
  return db.transaction(async (tx) => {
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.id, invoiceId),
          eq(invoices.businessId, businessId),
          eq(invoices.docType, "sale"),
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
        `Bill ${invoice.invoiceNo} is already cancelled.`,
      );
    }
    // Puts back only what this bill took: nothing if it was saved with stock tracking off.
    await returnStock(tx, { businessId, userId, invoiceId });
    if (invoice.grandTotal > 0) {
      await tx.insert(ledgerEntries).values({
        businessId,
        contactId: invoice.billedToContactId,
        entryType: "cancel",
        invoiceId,
        date: invoice.date,
        debit: 0,
        credit: invoice.grandTotal,
        narration: `Cancelled sale bill ${invoice.invoiceNo}`,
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
      .where(
        and(eq(invoices.id, invoiceId), eq(invoices.businessId, businessId)),
      )
      .returning();
    if (!row) {
      throw new Error("cancelSale: update returned no row.");
    }
    await tx.insert(auditLogs).values({
      businessId,
      userId,
      tableName: "invoices",
      recordId: invoiceId,
      action: "cancel",
      oldData: { status: "active" },
      newData: { status: "cancelled", reason: input.reason },
    });
    return row;
  });
}
