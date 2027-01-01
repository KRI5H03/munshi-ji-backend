// The Summary page: sales, purchases, money and GST of one firm. Everything is worked out from the
// active bills and payments each time; no total is stored. Every query is limited to the firm.
import { and, asc, count, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { invoiceLines, invoices, invoiceTaxSummary, payments } from "../db/schema/index.js";
import { db } from "../db/connection.js";
import type { Tx } from "./counter.service.js";
import { getGstOpening } from "./gst-opening.service.js";
import { todayInIndia } from "../core/payments.js";
import type { Order, Paging } from "../core/paging.js";
import { addFigures, gstRows, noFigures, yearRows, yearTable, type MonthFigures, type Period } from "../core/summary.js";

/** One moment in time: a bill saved while we read cannot make two tables disagree. */
const snapshot = <T>(read: (tx: Tx) => Promise<T>): Promise<T> =>
  db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });

/** Postgres sends sums as text. */
const paise = (v: string | number | null): number => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new Error(`summary: ${v} is not whole paise.`);
  return n;
};
const sum = (c: unknown) => sql`coalesce(sum(${c}), 0)`.mapWith(paise);

const ownBills = (businessId: string) =>
  and(eq(invoices.businessId, businessId), eq(invoices.status, "active"), inArray(invoices.docType, ["sale", "purchase"]));
const billsIn = (businessId: string, p: Period) => and(ownBills(businessId), gte(invoices.date, p.from), lte(invoices.date, p.to));

/** Every month that has an active bill or payment. All totals on the page come from here. */
async function figuresByMonth(tx: Tx, businessId: string): Promise<Map<string, MonthFigures>> {
  const billMonth = sql<string>`to_char(${invoices.date}, 'YYYY-MM')`;
  const payMonth = sql<string>`to_char(${payments.date}, 'YYYY-MM')`;
  const [bills, money] = await Promise.all([
    tx
      .select({
        month: billMonth,
        docType: invoices.docType,
        n: count(),
        total: sum(invoices.grandTotal),
        cgst: sum(invoices.cgst),
        sgst: sum(invoices.sgst),
        igst: sum(invoices.igst),
      })
      .from(invoices)
      .where(ownBills(businessId))
      .groupBy(sql`1`, invoices.docType),
    tx
      .select({ month: payMonth, direction: payments.direction, amount: sum(payments.amount) })
      .from(payments)
      .where(and(eq(payments.businessId, businessId), eq(payments.status, "active")))
      .groupBy(sql`1`, payments.direction),
  ]);
  const out = new Map<string, MonthFigures>();
  const at = (month: string) => {
    const f = out.get(month) ?? noFigures();
    out.set(month, f);
    return f;
  };
  for (const b of bills) {
    const f = at(b.month);
    const gst = { cgst: b.cgst, sgst: b.sgst, igst: b.igst };
    f.bills += b.n;
    if (b.docType === "sale") {
      f.sales = b.total;
      f.collected = gst;
    } else {
      f.purchases = b.total;
      f.credit = gst;
    }
  }
  for (const m of money) at(m.month)[m.direction] = m.amount;
  return out;
}

/** GET /summary/years */
export async function listYears(businessId: string, today = todayInIndia()) {
  return snapshot(async (tx) => {
    const years = yearRows(await figuresByMonth(tx, businessId), await getGstOpening(businessId, tx), today.slice(0, 7));
    return { years, total: addFigures(years) };
  });
}

/** GET /summary/years/:fy — the tables, and GST to pay for the months of that year. */
export async function getYear(businessId: string, fy: string, today = todayInIndia()) {
  return snapshot(async (tx) => {
    const byMonth = await figuresByMonth(tx, businessId);
    const opening = await getGstOpening(businessId, tx);
    const table = yearTable(byMonth, fy);
    const inYear = new Set(table.months.map((m) => m.month));
    const all = gstRows(byMonth, opening, today.slice(0, 7));
    return { fy, ...table, gst: { opening, startsIn: all[0]?.month ?? null, rows: all.filter((r) => inYear.has(r.month)) } };
  });
}

export type BillKind = "all" | "sales" | "purchases";

const billColumns = {
  id: invoices.id,
  docType: invoices.docType,
  date: invoices.date,
  billNo: sql<string>`coalesce(${invoices.invoiceNo}, ${invoices.supplierInvoiceNo})`,
  partyId: invoices.billedToContactId,
  partyName: invoices.billedToName,
  partyGstin: invoices.billedToGstin,
  stateCode: invoices.billedToStateCode,
  taxable: invoices.taxable,
  cgst: invoices.cgst,
  sgst: invoices.sgst,
  igst: invoices.igst,
  roundOff: invoices.roundOff,
  total: invoices.grandTotal,
};

/** Every active bill of the period and one kind, in order. Our own bill numbers run in order within a day. */
function billsQuery(tx: Tx, businessId: string, p: Period, kind: BillKind, order: Order) {
  const dir = order === "oldest" ? asc : desc;
  return tx
    .select(billColumns)
    .from(invoices)
    .where(and(billsIn(businessId, p), kind === "all" ? undefined : eq(invoices.docType, kind === "sales" ? "sale" : "purchase")))
    .orderBy(dir(invoices.date), dir(invoices.docType), dir(invoices.serial), dir(invoices.createdAt), dir(invoices.id));
}

/** Sales and purchases of the period: totals of the bills, and the same split by GST rate. */
async function splitByRate(tx: Tx, businessId: string, p: Period) {
  const [totals, rates] = await Promise.all([
    tx
      .select({
        docType: invoices.docType,
        bills: count(),
        taxable: sum(invoices.taxable),
        cgst: sum(invoices.cgst),
        sgst: sum(invoices.sgst),
        igst: sum(invoices.igst),
        roundOff: sum(invoices.roundOff),
        total: sum(invoices.grandTotal),
      })
      .from(invoices)
      .where(billsIn(businessId, p))
      .groupBy(invoices.docType),
    tx
      .select({
        docType: invoices.docType,
        gstRateBp: invoiceTaxSummary.gstRateBp,
        taxable: sum(invoiceTaxSummary.taxable),
        cgst: sum(invoiceTaxSummary.cgst),
        sgst: sum(invoiceTaxSummary.sgst),
        igst: sum(invoiceTaxSummary.igst),
      })
      .from(invoiceTaxSummary)
      .innerJoin(invoices, eq(invoices.id, invoiceTaxSummary.invoiceId))
      .where(and(billsIn(businessId, p), eq(invoiceTaxSummary.businessId, businessId)))
      .groupBy(invoices.docType, invoiceTaxSummary.gstRateBp)
      .orderBy(asc(invoiceTaxSummary.gstRateBp)),
  ]);
  const side = (docType: "sale" | "purchase") => {
    const { docType: _d, ...t } = totals.find((x) => x.docType === docType) ?? { docType, bills: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0, total: 0 };
    return { ...t, rates: rates.filter((r) => r.docType === docType).map(({ docType: _r, ...r }) => r) };
  };
  return { sales: side("sale"), purchases: side("purchase") };
}

const head = (p: Period) => ({ fy: p.fy, period: p.period, from: p.from, to: p.to });

/** GET /summary/years/:fy/periods/:period — one page of bills, or all of them for Print. */
export async function getPeriod(businessId: string, p: Period, q: { kind: BillKind; order: Order; paging: Paging; all: boolean }) {
  return snapshot(async (tx) => {
    const split = await splitByRate(tx, businessId, p);
    const total = (q.kind === "purchases" ? 0 : split.sales.bills) + (q.kind === "sales" ? 0 : split.purchases.bills);
    const query = billsQuery(tx, businessId, p, q.kind, q.order);
    const rows = await (q.all ? query : query.limit(q.paging.pageSize).offset(q.paging.offset));
    const page = q.all ? { page: 1, pageSize: Math.max(1, rows.length) } : { page: q.paging.page, pageSize: q.paging.pageSize };
    return { ...head(p), ...split, bills: { rows, ...page, total } };
  });
}

/** Sales by HSN code and GST rate. Pieces come from the bill lines, tax from the bills' own tax tables. */
async function hsnSummary(tx: Tx, businessId: string, p: Period) {
  const sales = and(billsIn(businessId, p), eq(invoices.docType, "sale"));
  const [tax, qty] = await Promise.all([
    tx
      .select({
        hsnCode: invoiceTaxSummary.hsnCode,
        gstRateBp: invoiceTaxSummary.gstRateBp,
        taxable: sum(invoiceTaxSummary.taxable),
        cgst: sum(invoiceTaxSummary.cgst),
        sgst: sum(invoiceTaxSummary.sgst),
        igst: sum(invoiceTaxSummary.igst),
      })
      .from(invoiceTaxSummary)
      .innerJoin(invoices, eq(invoices.id, invoiceTaxSummary.invoiceId))
      .where(and(sales, eq(invoiceTaxSummary.businessId, businessId)))
      .groupBy(invoiceTaxSummary.hsnCode, invoiceTaxSummary.gstRateBp)
      .orderBy(asc(invoiceTaxSummary.hsnCode), asc(invoiceTaxSummary.gstRateBp)),
    tx
      .select({ hsnCode: invoiceLines.hsnCode, gstRateBp: invoiceLines.gstRateBp, unit: invoiceLines.unit, qty: sum(invoiceLines.qty) })
      .from(invoiceLines)
      .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .where(and(sales, eq(invoiceLines.businessId, businessId)))
      .groupBy(invoiceLines.hsnCode, invoiceLines.gstRateBp, invoiceLines.unit)
      .orderBy(asc(invoiceLines.unit)),
  ]);
  return tax.map((t) => ({
    ...t,
    quantities: qty.filter((x) => x.hsnCode === t.hsnCode && x.gstRateBp === t.gstRateBp).map(({ unit, qty: n }) => ({ unit, qty: n })),
  }));
}

/** GET /summary/years/:fy/periods/:period/export — everything the CA's Excel file needs, read at one moment. */
export async function getExport(businessId: string, p: Period, today = todayInIndia()) {
  return snapshot(async (tx) => {
    const split = await splitByRate(tx, businessId, p);
    const saleBills = await billsQuery(tx, businessId, p, "sales", "oldest");
    const purchaseBills = await billsQuery(tx, businessId, p, "purchases", "oldest");
    const hsn = await hsnSummary(tx, businessId, p);
    const gst = gstRows(await figuresByMonth(tx, businessId), await getGstOpening(businessId, tx), today.slice(0, 7));
    return { ...head(p), ...split, saleBills, purchaseBills, hsn, gst: gst.filter((r) => p.months.includes(r.month)) };
  });
}
